import React, { useState } from 'react';
import { gateRejectionCode, type GateActionOperation } from '../security/gateActionDiagnostic';
import { BuildIdentity } from './BuildIdentity';
import type { ArchiveProfile, NewArchiveSetup } from '../security/initialArchiveSetup';
import type { VaultGateState } from '../security/secureAppStorage';

export interface VaultGateProps {
  state: VaultGateState;
  children: React.ReactNode;
  onSetup: (password: string, setup: NewArchiveSetup) => Promise<void>;
  onUnlock: (password: string) => Promise<void>;
  onMigrate: (password: string) => Promise<void>;
  onRetry: () => void;
  onRecovery?: (password: string) => Promise<void>;
  onDiscardIncomplete?: (password: string) => Promise<void>;
  errorMessage?: string | null;
  unlockOperation?: 'unlock' | 'resume';
}

export const VaultGate: React.FC<VaultGateProps> = ({
  state,
  children,
  onSetup,
  onUnlock,
  onMigrate,
  onRecovery,
  onDiscardIncomplete,
  onRetry,
  errorMessage,
  unlockOperation = 'unlock'
}) => {
  const [password, setPassword] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [mode, setMode] = useState<'professional' | 'demo' | null>(null);
  const [profile, setProfile] = useState<ArchiveProfile>({ school: '', year: '', teacher: '', subject: '' });
  React.useEffect(() => {
    setPassword('');
    setConfirmDiscard(false);
    setMode(null);
    setProfile({ school: '', year: '', teacher: '', subject: '' });
    setActionError(null);
  }, [state]);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // A bootstrap reinspection can change the gate and clear the form before
  // the qualification observer samples it. Retain only the categorical result.
  const [actionDiagnostic, setActionDiagnostic] = useState<{ operation: GateActionOperation; code: string } | null>(null);
  React.useEffect(() => {
    if (state === 'READY') setActionDiagnostic(null);
  }, [state]);

  if (state === 'READY') {
    return <>{children}</>;
  }

  const runSecureAction = async (action: (value: string) => Promise<void>, operation: GateActionOperation) => {
    if (!password) {
      setActionDiagnostic({ operation, code: 'PASSWORD_REQUIRED' });
      setActionError('Inserisci la password locale.');
      return;
    }

    setSubmitting(true);
    setConfirmDiscard(false);
    setActionDiagnostic(null);
    setActionError(null);
    try {
      await action(password);
      setPassword('');
    } catch (error) {
      setActionDiagnostic({ operation, code: gateRejectionCode(error) });
      setActionError(error instanceof Error ? error.message : 'Operazione di sicurezza non riuscita.');
    } finally {
      setSubmitting(false);
    }
  };

  let title = 'Protezione del Registro';
  let description = 'Verifica dello stato di sicurezza locale in corso.';
  let actionLabel: string | null = null;
  let action: ((value: string) => Promise<void>) | null = null;

  let operation: GateActionOperation = unlockOperation;
  if (state === 'SETUP_REQUIRED') {
    operation = mode === 'professional' ? 'setup-professional' : 'setup-demo';
    title = 'Configura archivio protetto';
    description = 'Scegli come iniziare. I dati rimangono protetti sul dispositivo.';
    actionLabel = mode === 'professional' ? 'Crea il mio registro' : 'Avvia la prova';
    if (mode !== null) {
      action = value => onSetup(value, mode === 'professional' ? { mode, profile } : { mode });
    }
  } else if (state === 'MIGRATION_REQUIRED') {
    operation = 'migrate';
    title = 'Proteggi i dati esistenti';
    description = 'I dati locali esistenti devono essere trasferiti nell’archivio protetto prima di aprire il Registro.';
    actionLabel = 'Proteggi i dati esistenti';
    action = onMigrate;
  } else if (state === 'RECOVERY_REQUIRED') {
    title = 'Recupera configurazione interrotta';
    description = 'Inserisci la password originale. Il recupero avviene solo se tutti i dati cifrati sono completi e verificabili. Nessun dato viene cancellato automaticamente.';
    actionLabel = 'Verifica e recupera archivio';
    action = onRecovery ?? null;
  } else if (state === 'LOCKED') {
    title = 'Sblocca Registro';
    description = 'L’archivio locale è protetto. Inserisci la password per accedere al Registro.';
    actionLabel = 'Sblocca Registro';
    action = onUnlock;
  } else if (state === 'MIGRATING') {
    title = 'Protezione dati in corso';
    description = 'Il Registro sta verificando e trasferendo i dati nell’archivio cifrato. I dati restano nascosti fino al completamento.';
  } else if (state === 'ERROR') {
    title = 'Sicurezza non disponibile';
    description = errorMessage || 'Il Registro non può aprire i dati in modo sicuro. I dati non saranno aperti senza protezione.';
  }

  return (
    <div className="min-h-screen bg-[#030712] text-slate-100 flex items-center justify-center p-5">
      <section className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900/90 p-6 shadow-xl"
        data-gate-operation={actionDiagnostic?.operation} data-gate-error-code={actionDiagnostic?.code}>
        <p className="text-xs font-semibold uppercase tracking-widest text-cyan-300">Registro Docente</p>
        <h1 className="mt-2 text-2xl font-bold">{title}</h1>
        <p className="mt-3 text-sm leading-6 text-slate-300">{description}</p>

        {state === 'SETUP_REQUIRED' && (
          <fieldset className="mt-5 space-y-3" disabled={submitting}>
            <legend className="text-sm font-semibold">Come vuoi iniziare?</legend>
            <label className="flex items-start gap-3 rounded-lg border border-slate-600 p-3">
              <input type="radio" name="archive-mode" value="professional" checked={mode === 'professional'}
                onChange={() => { setMode('professional'); setActionError(null); setActionDiagnostic(null); }} className="mt-1" />
              <span><strong>Archivio professionale</strong><span className="block text-sm text-slate-300">Inizia con un registro vuoto.</span></span>
            </label>
            <label className="flex items-start gap-3 rounded-lg border border-slate-600 p-3">
              <input type="radio" name="archive-mode" value="demo" checked={mode === 'demo'}
                onChange={() => { setMode('demo'); setActionError(null); setActionDiagnostic(null); }} className="mt-1" />
              <span><strong>Ambiente dimostrativo</strong><span className="block text-sm text-slate-300">Esplora con dati di esempio, non reali.</span></span>
            </label>
          </fieldset>
        )}

        {action && (
          <form
            className="mt-6 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void runSecureAction(action, operation);
            }}
          >
            {state === 'SETUP_REQUIRED' && mode === 'professional' && (
              <fieldset className="space-y-3" disabled={submitting}>
                <legend className="text-sm font-semibold">Il tuo profilo</legend>
                {([
                  ['school', 'Istituto'], ['year', 'Anno scolastico'],
                  ['teacher', 'Docente'], ['subject', 'Disciplina']
                ] as const).map(([key, label]) => (
                  <label key={key} className="block text-sm font-medium">
                    {label}
                    <input required value={profile[key]}
                      onChange={event => setProfile(previous => ({ ...previous, [key]: event.target.value }))}
                      className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-3 text-slate-100" />
                  </label>
                ))}
              </fieldset>
            )}
            <label className="block text-sm font-medium" htmlFor="vault-password">
              Password locale
            </label>
            <input
              id="vault-password"
              type="password"
              autoComplete={state === 'SETUP_REQUIRED' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(event) => { setPassword(event.target.value); setConfirmDiscard(false); }}
              disabled={submitting}
              className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-3 text-slate-100"
            />
            {actionError && <p className="text-sm text-rose-300">{actionError}</p>}
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-cyan-600 px-4 py-3 font-semibold text-white disabled:opacity-60"
            >
              {submitting ? 'Operazione in corso…' : actionLabel}
            </button>
            {state === 'RECOVERY_REQUIRED' && onDiscardIncomplete && (
              <fieldset disabled={submitting} className="space-y-3 border-t border-slate-700 pt-4">
                <legend className="sr-only">Riparti dalla configurazione iniziale</legend>
                <p className="text-sm leading-6 text-slate-300">Se la configurazione iniziale è incompleta, puoi annullarla e ripartire. Verranno rimossi soltanto i dati parziali di questa configurazione. I dati locali precedenti non saranno cancellati. Chiudi le altre finestre del Registro prima di proseguire.</p>
                <label className="flex items-start gap-3 text-sm leading-6">
                  <input type="checkbox" checked={confirmDiscard} onChange={event => setConfirmDiscard(event.target.checked)} className="mt-1" />
                  <span>Confermo di annullare la configurazione incompleta</span>
                </label>
                <button type="button" disabled={submitting || !confirmDiscard || !password}
                  onClick={() => { if (confirmDiscard && password) void runSecureAction(onDiscardIncomplete, 'restart-setup'); }}
                  className="w-full rounded-lg border border-slate-500 px-4 py-3 font-semibold disabled:opacity-50">
                  Annulla configurazione incompleta
                </button>
              </fieldset>
            )}
          </form>
        )}

        {state === 'ERROR' && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-6 w-full rounded-lg border border-slate-600 px-4 py-3 font-semibold"
          >
            Riprova controllo sicurezza
          </button>
        )}
        <div className="mt-5"><BuildIdentity /></div>
      </section>
    </div>
  );
};
