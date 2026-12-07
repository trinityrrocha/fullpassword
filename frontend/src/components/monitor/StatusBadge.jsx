import { agentStatus, TONES } from '../../utils/monitor';

export default function StatusBadge({ agent }) {
  const status = agentStatus(agent);
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${TONES[status.tone]}`}>{status.label}</span>;
}
