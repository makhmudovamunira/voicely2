import { t, langInfo } from '../i18n.js';
import { Avatar } from './GroupInfoModal.jsx';

export default function IncomingCall({ invite, lang, onAccept, onDecline }) {
  const s = t(lang);
  const isGroup = invite.conversation.type === 'group';
  return (
    <div className="incoming" role="alertdialog" aria-label={s.incomingCall}>
      <div className="incoming-card card">
        <div className="pulse-ring"><Avatar name={invite.from.name} /></div>
        <div className="incoming-text">
          <div className="muted small">{s.incomingCall}</div>
          <div className="name">{invite.from.name} {langInfo(invite.from.language).flag}</div>
          {isGroup && <div className="muted small">{s.incomingGroup(invite.conversation.name)}</div>}
        </div>
        <div className="incoming-actions">
          <button className="round-btn decline" onClick={onDecline} aria-label={s.decline} title={s.decline}>✕</button>
          <button className="round-btn accept" onClick={onAccept} aria-label={s.accept} title={s.accept}>📞</button>
        </div>
      </div>
    </div>
  );
}
