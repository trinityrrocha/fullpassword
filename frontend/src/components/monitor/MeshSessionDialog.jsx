import { useRef, useState } from 'react';
import FormDialog from '../FormDialog';
import { secondaryButton } from './ui';

const TITLES = { desktop: 'Tela remota', terminal: 'Terminal remoto', files: 'Arquivos remotos' };

// The MeshCentral screen inside the panel. The login address is single use: reopening asks for the password again.
// Closing first sends the frame to MeshCentral's logout, so the browser does not keep a logged-in MeshCentral session behind.
export default function MeshSessionDialog({ session, deviceName, onClose }) {
  const frame = useRef(null);
  const [closing, setClosing] = useState(false);
  const close = () => {
    if (closing) return;
    setClosing(true);
    if (frame.current && session.logout_url) { frame.current.src = session.logout_url; setTimeout(onClose, 900); } else onClose();
  };
  const title = `${TITLES[session.view] || 'Sessão remota'}: ${deviceName}`;
  return (
    <FormDialog title={title} description={session.control ? 'Acesso com controle. Tudo o que você fizer age no computador do cliente.' : 'Somente visualização.'} onClose={close} guardChanges={false} size="xl"
      footer={<button type="button" className={secondaryButton} onClick={close} disabled={closing}>{closing ? 'Encerrando a sessão…' : 'Encerrar sessão'}</button>}>
      <iframe ref={frame} title={title} src={session.url} referrerPolicy="no-referrer" allow="clipboard-read; clipboard-write; fullscreen"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals" className="h-[70vh] w-full rounded-md border border-slate-300 bg-black dark:border-slate-600" />
    </FormDialog>
  );
}
