import { useState } from 'react';
import { LogOut, Monitor } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Avatar, Sheet } from './parts.jsx';

// The signed-in person, top right: the full site (everything the phone screens leave out), sign out.
export default function AccountButton({ onOpenFullSite }) {
  const { currentUser, logout } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const signOut = () => logout().catch(e => toast.error(e.message));
  return (
    <>
      <button type="button" className="ph-icon-button" aria-label="Your account" onClick={() => setOpen(true)}><Avatar name={currentUser.name} size={30} /></button>
      {open && (
        <Sheet label="Your account" onClose={() => setOpen(false)}>
          <div className="ph-row">
            <Avatar name={currentUser.name} size={36} />
            <div className="ph-grow"><p className="ph-strong">{currentUser.name}</p><p className="ph-small ph-muted">Admin</p></div>
          </div>
          <button type="button" className="ph-button ph-white ph-wide ph-gap-top" onClick={onOpenFullSite}><Monitor size={18} aria-hidden="true" />Open the full site</button>
          <button type="button" className="ph-button ph-plain ph-wide" onClick={signOut}><LogOut size={18} aria-hidden="true" />Sign out</button>
        </Sheet>
      )}
    </>
  );
}
