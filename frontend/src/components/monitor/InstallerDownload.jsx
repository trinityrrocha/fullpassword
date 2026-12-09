import { formatBytes } from '../../utils/monitor';
import { formatDateTime } from '../../utils/spfbl';
import { primaryButton } from './ui';

// The signed MSI of the agent is always the same file for every installation: it asks for the installation code and the code carries the
// server. The file is served by the project's published release; the panel only points at it (and shows its checksum).
export function InstallerButton({ info, className = primaryButton, children = 'Baixar instalador' }) {
  if (!info || info.state !== 'available') return null;
  const i = info.installer;
  return <a href={i.url} className={`${className} inline-block text-center no-underline`} rel="noopener noreferrer" data-testid="installer-download">{children} (v{i.version})</a>;
}

export function InstallerDetails({ info }) {
  if (!info) return <p className="text-sm text-slate-600">Verificando o instalador…</p>;
  if (info.state !== 'available') {
    return (
      <p role="status" className="text-sm text-amber-900" data-testid="installer-missing">
        {info.state === 'none' ? 'Nenhum instalador (MSI) está disponível ainda: nem release publicada, nem arquivo enviado.' : 'Não foi possível consultar o instalador agora.'} Envie um arquivo em Instalador (enviar) ou publique uma release; depois o botão de download aparece aqui.
      </p>
    );
  }
  const i = info.installer;
  return (
    <div className="space-y-1 text-sm" data-testid="installer-details">
      <p>Arquivo <strong>{i.name}</strong>{i.size ? ` (${formatBytes(i.size)})` : ''}{i.published_at ? `, ${i.source === 'upload' ? 'enviado' : 'publicado'} em ${formatDateTime(i.published_at)}` : ''}{i.source === 'upload' ? ' pelo painel' : ' na release do projeto'}.</p>
      {i.sha256 && <p className="break-all">SHA-256: <code className="text-xs">{i.sha256}</code></p>}
      {i.source === 'upload' && !i.signature_marker && <p className="text-amber-900">Este arquivo não traz assinatura digital: o Windows mostra <em>Editor desconhecido</em> e o SmartScreen pode pedir confirmação. Serve para teste.</p>}
      {i.source === 'upload' && i.signature_marker && <p>O arquivo traz uma assinatura digital. O servidor <strong>não</strong> verifica se ela é válida: confira no Windows (Propriedades &gt; Assinaturas digitais).</p>}
      {i.source !== 'upload' && i.self_signed && <p className="text-amber-900">Esta versão é assinada com um certificado de homologação: o Windows mostra <em>Editor desconhecido</em> nos computadores em que esse certificado não foi instalado.</p>}
    </div>
  );
}
