import { TbGitBranch, TbLayoutDashboard, TbMail } from 'react-icons/tb';
import { AskActions, FINE_PRINT, ModalFrame, useModalParts, type AccountModalProps } from './shared';
import './version-a.css';

const POINTS = [
  {
    icon: <TbLayoutDashboard />,
    label: 'Stacktape Console',
    line: 'Logs, metrics, costs, and deploy history for every stack.'
  },
  { icon: <TbGitBranch />, label: 'Git-push deploys', line: 'Deploy stacks from Git pushes.' },
  { icon: <TbMail />, label: 'Help on failed deploys', line: 'Stacktape sees the error and emails you.' }
];

/** A. One ask: what the account gives, as three points with icons, then the form. */
export function VersionA(props: AccountModalProps) {
  const parts = useModalParts(props);
  return (
    <ModalFrame actions={<AskActions parts={parts} props={props} />} props={props} title={parts.askTitle} version="a">
      {parts.isAtForm && (
        <div className="w-modal-a-intro">
          <ul className="w-modal-points">
            {POINTS.map(({ icon, label, line }) => (
              <li key={label}>
                <span aria-hidden className="w-modal-point-icon">
                  {icon}
                </span>
                <span className="w-modal-point-text">
                  <strong>{label}</strong>
                  <span>{line}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="w-modal-fine">{FINE_PRINT}</p>
        </div>
      )}
      {parts.steps(parts.actionSlot)}
    </ModalFrame>
  );
}
