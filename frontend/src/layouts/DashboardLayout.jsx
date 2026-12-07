import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import { SHELL_ROOT, SHELL_MAIN, SHELL_SCROLLER } from './shellClasses';
import { Users, Settings, Shield, LogOut, Menu, X, Building2, MailSearch, Globe, LayoutDashboard, Activity } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import UserProfileModal from '../components/UserProfileModal';
import ProfileSecurityDialog from '../components/ProfileSecurityDialog';
import ScreenProtection from '../components/ScreenProtection';
import api from '../services/api';
import { SCREEN_PROTECTION_CHANGED_EVENT } from '../utils/screenProtection';
import useClearOnVaultLock from '../hooks/useClearOnVaultLock';
import UserCryptoIdentitySetup from '../components/UserCryptoIdentitySetup';
import SecurityNotificationsMenu from '../components/SecurityNotificationsMenu';
import ThemeToggle from '../components/ThemeToggle';
import DesktopNavigation from '../components/DesktopNavigation';
import useModulesMenu from '../hooks/useModulesMenu';
import { normalizeNavigationPreferences } from '../utils/navigationPreferences';
import { combineUpdateNotification, isUpdateSuperAdmin, UPDATE_STATUS_CHANGED } from '../utils/updateNotifications';

export default function DashboardLayout() {
  const navigate = useNavigate();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => {
    if (!isMobileMenuOpen) return undefined;
    const closeOnEscape = (event) => { if (event.key === 'Escape') setIsMobileMenuOpen(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [isMobileMenuOpen]);
  // The app shell scrolls its own content area. The document itself must never scroll: anything that leaks past the shell (a stray
  // absolutely positioned element, a tooltip, a portal) would otherwise add a second scrollbar and drag the menu away with the wheel.
  useEffect(() => {
    document.documentElement.classList.add('app-shell-active');
    return () => document.documentElement.classList.remove('app-shell-active');
  }, []);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isVaultPolicyDialogOpen,setIsVaultPolicyDialogOpen]=useState(false);
  const [notifications, setNotifications] = useState({ unread_count: 0, items: [] });
  const [updateStatus, setUpdateStatus] = useState(null);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [screenProtectionEnabled, setScreenProtectionEnabled] = useState(true);

  const { user, logout, vaultLockReason } = useAuth();
  const topNavigation = normalizeNavigationPreferences(user).menu_position === 'top';
  const canSeeUpdates = isUpdateSuperAdmin(user);
  const combinedNotifications = combineUpdateNotification(notifications, updateStatus, canSeeUpdates);
  const mustChangePassword = user?.must_change_password === true;

  useClearOnVaultLock(() => {
    setIsMobileMenuOpen(false);
    setIsProfileModalOpen(false);
    setIsNotificationsOpen(false);
  });

  useEffect(() => {
    if (!canSeeUpdates) return undefined;
    let active = true;
    const refresh = () => api.get('/system/update/status', { timeout: 5000 })
      .then(({ data }) => { if (active) setUpdateStatus(data); })
      .catch(() => { /* Cache indisponível não interrompe a sessão. */ });
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener(UPDATE_STATUS_CHANGED, refresh);
    const interval = window.setInterval(refresh, 15 * 60 * 1000);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(UPDATE_STATUS_CHANGED, refresh);
    };
  }, [canSeeUpdates, user?.id]);

  useEffect(() => {
    if (!user?.is_super_admin) return undefined;
    let isMounted = true;
    const refreshNotifications = () => {
      api.get('/system/security-notifications')
        .then((response) => {
          if (isMounted) setNotifications(response.data);
        })
        .catch(() => {
          if (isMounted) setNotifications({ unread_count: 0, items: [] });
        });
    };

    refreshNotifications();
    const refreshInterval = window.setInterval(refreshNotifications, 60000);
    return () => {
      isMounted = false;
      window.clearInterval(refreshInterval);
    };
  }, [user?.is_super_admin]);

  useEffect(() => {
    if (!user?.id) return undefined;

    let isMounted = true;
    const handleProtectionChange = (event) => {
      setScreenProtectionEnabled(event.detail?.enabled !== false);
    };

    window.addEventListener(SCREEN_PROTECTION_CHANGED_EVENT, handleProtectionChange);
    api.get('/system/screen-protection')
      .then((response) => {
        if (isMounted) setScreenProtectionEnabled(response.data.enabled !== false);
      })
      .catch(() => {
        if (isMounted) setScreenProtectionEnabled(true);
      });

    return () => {
      isMounted = false;
      window.removeEventListener(SCREEN_PROTECTION_CHANGED_EVENT, handleProtectionChange);
    };
  }, [user?.id]);

  const closeNotifications = useCallback(() => {
    setIsNotificationsOpen(false);
  }, []);

  const openNotification = async (targetUrl) => {
    setIsNotificationsOpen(false);
    if (targetUrl === '/settings?section=update' && canSeeUpdates) {
      try {
        const { data } = await api.post('/system/update/mark-seen', {}, { timeout: 5000 });
        setUpdateStatus((current) => current?.available_commit === data.seen_commit ? { ...current, notification_unread: false } : current);
      } catch { /* Navegação continua mesmo se a marcação de leitura falhar. */ }
    }
    navigate(targetUrl);
  };

  const toggleNotifications = async () => {
    if (isNotificationsOpen) {
      setIsNotificationsOpen(false);
      return;
    }

    setIsNotificationsOpen(true);
    let response;
    try {
      response = await api.get('/system/security-notifications');
    } catch {
      return;
    }

    const nextNotifications = response.data || { unread_count: 0, items: [] };
    setNotifications(nextNotifications);
    const unreadCount = Number(nextNotifications.unread_count || 0);
    const seenThrough = nextNotifications.items?.[0]?.created_at;
    if (unreadCount <= 0 || !seenThrough) return;

    setNotifications((current) => ({ ...current, unread_count: 0 }));
    try {
      const seenResponse = await api.post('/system/security-notifications/mark-seen', {
        seen_through: seenThrough
      });
      setNotifications((current) => ({
        ...current,
        unread_count: Number(seenResponse.data?.unread_count || 0),
        last_seen_at: seenResponse.data?.last_seen_at || seenThrough
      }));
    } catch {
      setNotifications((current) => ({ ...current, unread_count: unreadCount }));
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  // Optional modules: the server decides who sees which (booleans only); a failed call simply shows none.
  const { modules } = useModulesMenu(user?.id);
  const navigation = [
    ...(canSeeUpdates ? [{ name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard }] : []),
    { name: 'Clientes / Cofre', href: '/', icon: Building2 },
    ...(user?.role === 'admin' ? [{ name: 'Gestão de Equipe', href: '/team', icon: Users }] : []),
    ...(modules.spfbl === true ? [{ name: 'Mail Report', href: '/mailreport', icon: MailSearch }] : []),
    ...(modules.domain_manager === true ? [{ name: 'Domain Manager', href: '/domains', icon: Globe }] : []),
    ...(modules.monitor === true ? [{ name: 'Monitoramento', href: '/monitoring', icon: Activity }] : []),
    { name: 'Configurações', href: '/settings', icon: Settings },
  ];

  return (
    <ScreenProtection enabled={screenProtectionEnabled}>
      <div className={SHELL_ROOT}>
      {!topNavigation && <DesktopNavigation user={user} navigation={navigation} onProfile={() => setIsProfileModalOpen(true)} onLogout={handleLogout} />}

      {/* Mobile Header & Menu */}
      <div className="md:hidden fixed top-0 left-0 right-0 h-16 bg-slate-900 text-white flex items-center justify-between gap-2 px-4 z-50 dark:border-b dark:border-slate-800 dark:bg-slate-950">
        <div className="flex items-center">
          <Shield className="w-6 h-6 text-indigo-400 mr-2" />
          <span className="text-lg font-bold">FullPassword</span>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <button type="button" aria-label={isMobileMenuOpen ? 'Fechar menu' : 'Abrir menu'} aria-expanded={isMobileMenuOpen} aria-controls="mobile-menu" onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)} className="rounded focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-400">
            {isMobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>
      </div>

      {/* Mobile Menu Overlay */}
      {isMobileMenuOpen && (
        <div id="mobile-menu" className="md:hidden fixed inset-0 top-16 bg-slate-900 z-40 flex flex-col">
          <nav aria-label="Navegação principal" className="flex-1 px-4 py-6 space-y-2">
            {navigation.map((item) => (
              <Link
                key={item.name}
                to={item.href}
                aria-current={pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href)) ? 'page' : undefined}
                onClick={() => setIsMobileMenuOpen(false)}
                className="flex items-center px-4 py-3 text-base font-medium rounded-md text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <item.icon className="w-5 h-5 mr-3" />
                {item.name}
              </Link>
            ))}
          </nav>
          <div className="p-4 border-t border-slate-800">
            <button
              onClick={handleLogout}
              className="flex items-center w-full px-4 py-3 text-base font-medium text-red-400 rounded-md hover:bg-red-500/10"
            >
              <LogOut className="w-5 h-5 mr-3" />
              Sair
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className={SHELL_MAIN} data-app-shell="main">
        {topNavigation ? <DesktopNavigation user={user} navigation={navigation} onProfile={() => setIsProfileModalOpen(true)} onLogout={handleLogout}>
          <ThemeToggle />
          {canSeeUpdates && <SecurityNotificationsMenu notifications={combinedNotifications} isOpen={isNotificationsOpen} onToggle={toggleNotifications} onClose={closeNotifications} onNavigate={openNotification} />}
        </DesktopNavigation> : <div className="hidden h-[55px] shrink-0 items-center justify-end gap-2 border-b border-slate-200 bg-white px-8 md:flex dark:border-slate-800 dark:bg-slate-900">
          <ThemeToggle />
          {canSeeUpdates && (
            <SecurityNotificationsMenu
              notifications={combinedNotifications}
              isOpen={isNotificationsOpen}
              onToggle={toggleNotifications}
              onClose={closeNotifications}
              onNavigate={openNotification}
            />
          )}
        </div>}
        {user?.password_change_recommended && !mustChangePassword && (
          <button type="button" onClick={() => setIsProfileModalOpen(true)} className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-left text-sm text-amber-900 md:px-8 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            Sua senha está antiga. Recomendamos atualizá-la. Clique aqui para abrir seu perfil.
          </button>
        )}
        <div className={SHELL_SCROLLER} data-app-shell="scroller">
          {user?.vault_secret_change_required&&!mustChangePassword&&<div role="alert" className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
            <p>Sua senha dos cofres expirou. Altere-a para continuar usando os cofres.</p>
            <button type="button" onClick={()=>setIsVaultPolicyDialogOpen(true)} className="mt-2 rounded-md border border-amber-400 px-3 py-2 font-medium hover:bg-amber-100 focus-visible:outline dark:hover:bg-amber-900">Alterar senha dos cofres</button>
          </div>}
          {vaultLockReason === 'unlock-secret-changed' && <p role="status" className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200">Senha dos cofres alterada com sucesso. Desbloqueie seus cofres usando a nova senha.</p>}
          <Outlet />
        </div>
      </main>

      <UserProfileModal 
        isOpen={isProfileModalOpen || mustChangePassword}
        onClose={() => {
          if (!mustChangePassword) setIsProfileModalOpen(false);
        }}
        forcePasswordChange={mustChangePassword}
      />
      <UserCryptoIdentitySetup />
      {isVaultPolicyDialogOpen&&!mustChangePassword&&<ProfileSecurityDialog kind="vault" onClose={()=>setIsVaultPolicyDialogOpen(false)} />}
      </div>
    </ScreenProtection>
  );
}
