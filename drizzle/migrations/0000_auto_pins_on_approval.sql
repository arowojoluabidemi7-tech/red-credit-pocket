CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE public.pins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pin text NOT NULL UNIQUE CHECK (pin ~ '^NX-[0-9]{4}-[0-9]{4}$'),
  user_id uuid NOT NULL,
  deposit_id uuid NOT NULL UNIQUE REFERENCES public.deposits(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.pins TO authenticated;
GRANT ALL ON public.pins TO service_role;
ALTER TABLE public.pins ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read own or admin pins" ON public.pins FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR private.has_role(auth.uid(), 'admin'));

CREATE OR REPLACE FUNCTION public.approve_deposit(_deposit_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE d record; new_pin text; existing text; tries int := 0;
BEGIN
  IF NOT private.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'not allowed'; END IF;
  SELECT * INTO d FROM deposits WHERE id = _deposit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'payment not found'; END IF;
  SELECT pin INTO existing FROM pins WHERE deposit_id = _deposit_id;
  IF existing IS NOT NULL THEN RETURN existing; END IF;
  IF d.status = 'rejected' THEN RAISE EXCEPTION 'payment was rejected'; END IF;
  LOOP
    tries := tries + 1;
    new_pin := 'NX-' || lpad(((('x'||encode(gen_random_bytes(4),'hex'))::bit(32)::bigint) % 10000)::text,4,'0')
            || '-' || lpad(((('x'||encode(gen_random_bytes(4),'hex'))::bit(32)::bigint) % 10000)::text,4,'0');
    BEGIN
      INSERT INTO pins (pin, user_id, deposit_id) VALUES (new_pin, d.user_id, d.id);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF tries > 50 THEN RAISE; END IF;
    END;
  END LOOP;
  UPDATE deposits SET status='approved', admin_id=auth.uid(), reviewed_at=now() WHERE id=_deposit_id;
  INSERT INTO audit_log (admin_id, action, target_user_id, details)
    VALUES (auth.uid(), 'approve_payment', d.user_id, jsonb_build_object('deposit_id', d.id, 'pin', new_pin));
  RETURN new_pin;
END $$;

CREATE OR REPLACE FUNCTION public.reject_deposit(_deposit_id uuid, _note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d record;
BEGIN
  IF NOT private.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'not allowed'; END IF;
  SELECT * INTO d FROM deposits WHERE id = _deposit_id FOR UPDATE;
  IF NOT FOUND OR d.status <> 'pending' THEN RAISE EXCEPTION 'payment is not pending'; END IF;
  UPDATE deposits SET status='rejected', admin_note=_note, admin_id=auth.uid(), reviewed_at=now() WHERE id=_deposit_id;
  INSERT INTO audit_log (admin_id, action, target_user_id, details)
    VALUES (auth.uid(), 'reject_payment', d.user_id, jsonb_build_object('deposit_id', d.id));
END $$;
REVOKE EXECUTE ON FUNCTION public.approve_deposit(uuid) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.reject_deposit(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.approve_deposit(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reject_deposit(uuid, text) TO authenticated;
-- users must not self-approve
DROP POLICY IF EXISTS "user update own pending deposit" ON public.deposits;