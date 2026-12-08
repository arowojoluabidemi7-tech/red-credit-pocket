import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { db } from '@/lib/db';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { SITE } from '@/config';

type Deposit = { id: string; user_name: string | null; user_email: string | null; amount: number; reference: string; status: string; screenshot_url: string | null; created_at: string };

const AdminPayments: React.FC = () => {
  const navigate = useNavigate();
  const { session, loading } = useAuth();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);

  useEffect(() => { if (!loading && !session) navigate('/', { replace: true }); }, [loading, session, navigate]);

  const { data: isAdmin, isLoading: roleLoading } = useQuery({
    queryKey: ['is-admin', session?.user.id],
    enabled: !!session,
    queryFn: async () => {
      const { data } = await db.from('user_roles').select('role').eq('user_id', session!.user.id).eq('role', 'admin').maybeSingle();
      return !!data;
    },
  });

  const { data: deposits = [], isLoading, error } = useQuery({
    queryKey: ['admin-deposits'],
    enabled: !!isAdmin,
    queryFn: async () => {
      const { data, error } = await db.from('deposits').select('*').order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      return data as Deposit[];
    },
    refetchInterval: 10000,
  });

  const act = useMutation({
    mutationFn: async ({ id, approve }: { id: string; approve: boolean }) => {
      if (approve) {
        const { data, error } = await db.rpc('approve_deposit', { _deposit_id: id });
        if (error) throw error;
        return data as string;
      }
      const note = window.prompt('Reason for rejection (optional)') || null;
      const { error } = await db.rpc('reject_deposit', { _deposit_id: id, _note: note });
      if (error) throw error;
      return null;
    },
    onMutate: ({ id }) => setBusy(id),
    onSettled: () => { setBusy(null); qc.invalidateQueries({ queryKey: ['admin-deposits'] }); },
    onSuccess: (pin) => toast.success(pin ? `Approved — PIN ${pin} assigned` : 'Payment rejected'),
    onError: (e: Error) => toast.error(e.message),
  });

  const viewReceipt = async (path: string) => {
    const { data } = await db.storage.from('receipts').createSignedUrl(path, 300);
    if (data?.signedUrl) setReceipt(data.signedUrl);
  };

  if (loading || roleLoading) return <div className="p-6 text-center text-muted-foreground">Loading…</div>;
  if (!isAdmin) return <div className="p-6 text-center">Not authorized.</div>;

  return (
    <div className="min-h-screen bg-background p-4 max-w-2xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Payments</h1>
        <Button variant="outline" size="sm" onClick={() => navigate('/dashboard')}>Dashboard</Button>
      </div>
      {isLoading && <p className="text-muted-foreground">Loading payments…</p>}
      {error && <p className="text-destructive">Could not load payments.</p>}
      {deposits.map((d) => (
        <div key={d.id} className="bg-card rounded-xl p-4 space-y-2">
          <div className="flex justify-between">
            <div>
              <p className="font-semibold">{d.user_name || d.user_email}</p>
              <p className="text-xs text-muted-foreground">{d.user_email} · {d.reference}</p>
            </div>
            <div className="text-right">
              <p className="font-bold">{SITE.defaultCurrency}{Number(d.amount).toLocaleString()}</p>
              <p className="text-xs capitalize">{d.status}</p>
            </div>
          </div>
          <div className="flex gap-2">
            {d.screenshot_url && <Button size="sm" variant="outline" onClick={() => viewReceipt(d.screenshot_url!)}>View receipt</Button>}
            {d.status === 'pending' && (
              <>
                <Button size="sm" disabled={busy === d.id} onClick={() => act.mutate({ id: d.id, approve: true })}>Approve Payment</Button>
                <Button size="sm" variant="destructive" disabled={busy === d.id} onClick={() => act.mutate({ id: d.id, approve: false })}>Reject</Button>
              </>
            )}
          </div>
        </div>
      ))}
      {receipt && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center p-4 z-50" onClick={() => setReceipt(null)}>
          <img src={receipt} alt="Payment receipt" className="max-h-full max-w-full rounded-lg" />
        </div>
      )}
    </div>
  );
};

export default AdminPayments;
