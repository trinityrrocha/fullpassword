import { useState } from 'react';
import { secondaryButton } from './ui';

// A value to copy (a link, a command, a code). The text is selectable too, for browsers that refuse clipboard access.
export default function CopyRow({ label, value, testId, large = false }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); } catch { setCopied(false); } };
  return (
    <div>
      <p className="text-sm font-medium">{label}</p>
      <code data-testid={testId} className={`mt-1 block break-all rounded bg-white p-2 text-slate-900 ${large ? 'text-lg font-semibold tracking-widest' : 'text-xs'}`}>{value}</code>
      <button type="button" className={`${secondaryButton} mt-1`} onClick={copy}>{copied ? 'Copiado' : 'Copiar'}</button>
    </div>
  );
}
