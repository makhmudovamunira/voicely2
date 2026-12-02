import { t, langInfo } from '../i18n.js';
import Modal from './Modal.jsx';
import InviteLink from './InviteLink.jsx';

export default function GroupInfoModal({ lang, conversation, me, onClose, onLeave }) {
  const s = t(lang);
  return (
    <Modal title={conversation.name} onClose={onClose}>
      {conversation.type === 'group' && (
        <>
          <h4>{s.inviteLink}</h4>
          <InviteLink lang={lang} conversationId={conversation.id} />
          <div className="divider" />
        </>
      )}
      <h4>{s.members} · {conversation.members.length}</h4>
      <ul className="member-list">
        {conversation.members.map((m) => (
          <li key={m.id}>
            <Avatar name={m.name} />
            <div>
              <div>{m.name}{m.id === me.id ? ` (${s.you})` : ''}</div>
              <div className="muted small">{langInfo(m.language).flag} {s.writesIn(m.language)}</div>
            </div>
          </li>
        ))}
      </ul>
      <button className="btn danger-ghost" onClick={onLeave}>{s.leave}</button>
    </Modal>
  );
}

export function Avatar({ name, group = false }) {
  const initials = (name || '?').trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  let hash = 0;
  for (const ch of name || '') hash = (hash * 31 + ch.charCodeAt(0)) % 360;
  return (
    <span className="avatar" style={{ background: `hsl(${hash} 65% 55%)` }}>
      {group ? '👥' : initials}
    </span>
  );
}
