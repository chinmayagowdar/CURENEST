import React, { useState } from 'react';
import {
  Activity,
  Bell,
  Bluetooth,
  FileText,
  HeartPulse,
  Home,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Pill,
  Plus,
  Settings,
  Sparkles,
  Sun,
  User,
  Users,
  X,
} from 'lucide-react';
import { ActiveMemberContext, NavPage } from '../types/health';

export const NAV_ITEMS: Array<{ id: NavPage; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', shortLabel: 'Overview', icon: LayoutDashboard },
  { id: 'profile', label: 'My Health Profile', shortLabel: 'Profile', icon: User },
  { id: 'vitals', label: 'Vitals', shortLabel: 'Vitals', icon: HeartPulse },
  { id: 'activity', label: 'Activity & Sleep', shortLabel: 'Activity', icon: Activity },
  { id: 'reports', label: 'Reports', shortLabel: 'Reports', icon: FileText },
  { id: 'records', label: 'Medical Records', shortLabel: 'Records', icon: FileText },
  { id: 'medications', label: 'Medications', shortLabel: 'Meds', icon: Pill },
  { id: 'assistant', label: 'AI Health Agent', shortLabel: 'AI Agent', icon: Sparkles },
  { id: 'family', label: 'Family', shortLabel: 'Family', icon: Users },
  { id: 'devices', label: 'Devices', shortLabel: 'Devices', icon: Bluetooth },
  { id: 'alerts', label: 'Alerts', shortLabel: 'Alerts', icon: Bell },
  { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
];

interface LayoutProps {
  activePage: NavPage;
  onNavigate: (page: NavPage) => void;
  members: ActiveMemberContext[];
  selectedMember: ActiveMemberContext;
  onSelectMember: (uid: string) => void;
  demoMode: boolean;
  onToggleDemo: () => void;
  darkMode: boolean;
  onToggleTheme: () => void;
  onAddReading: () => void;
  onSignOut: () => void;
  userSignedIn: boolean;
  children: React.ReactNode;
}

export const Layout: React.FC<LayoutProps> = ({
  activePage,
  onNavigate,
  members,
  selectedMember,
  onSelectMember,
  demoMode,
  onToggleDemo,
  darkMode,
  onToggleTheme,
  onAddReading,
  onSignOut,
  userSignedIn,
  children,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);

  const mobilePrimary: NavPage[] = ['overview', 'vitals', 'family', 'devices'];
  const currentMeta = NAV_ITEMS.find((n) => n.id === activePage) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#F6F8F9] dark:bg-[#0B1215] text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden lg:flex flex-col w-60 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C21] sticky top-0 h-screen">
        <div className="px-5 py-5 border-b border-slate-100 dark:border-slate-800/80 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-teal-600 text-white flex items-center justify-center shrink-0">
            <HeartPulse className="w-4 h-4" />
          </div>
          <span className="text-lg font-semibold tracking-tight whitespace-nowrap">CureNest</span>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-0.5" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left whitespace-nowrap ${
                  active
                    ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-100 dark:border-slate-800 space-y-1">
          <button
            type="button"
            onClick={onToggleDemo}
            className="w-full px-3 py-2 rounded-lg text-xs font-medium text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {demoMode ? 'Exit demo mode' : 'Turn on demo mode'}
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{darkMode ? 'Light theme' : 'Dark theme'}</span>
          </button>
          {userSignedIn && (
            <button
              type="button"
              onClick={onSignOut}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="no-print sticky top-0 z-30 bg-white/95 dark:bg-[#111C21]/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800">
          <div className="px-4 lg:px-8 h-14 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="lg:hidden font-semibold text-teal-700 dark:text-teal-400 whitespace-nowrap shrink-0">
                CureNest
              </span>
              <h1 className="text-base lg:text-lg font-semibold truncate">{currentMeta.label}</h1>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {members.length > 0 && (
                <select
                  aria-label="Switch member"
                  value={selectedMember.uid}
                  onChange={(e) => onSelectMember(e.target.value)}
                  className="max-w-[140px] sm:max-w-[200px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-200 truncate"
                >
                  {members.map((m) => (
                    <option key={m.uid} value={m.uid}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}

              {(selectedMember.isSelf || demoMode) && (
                <button
                  type="button"
                  onClick={onAddReading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span className="hidden sm:inline">Add reading</span>
                </button>
              )}
            </div>
          </div>

          {demoMode && (
            <div className="px-4 lg:px-8 py-1.5 bg-amber-50 dark:bg-amber-950/50 border-t border-amber-200 dark:border-amber-900/60 flex items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
              <span>Demo data — generated in memory only, never saved to Firestore.</span>
              <button
                type="button"
                onClick={onToggleDemo}
                className="font-semibold underline whitespace-nowrap shrink-0"
              >
                Exit demo
              </button>
            </div>
          )}

          {!selectedMember.isSelf && !demoMode && (
            <div className="px-4 lg:px-8 py-1.5 bg-teal-50 dark:bg-teal-950/40 border-t border-teal-200 dark:border-teal-900/60 text-xs text-teal-900 dark:text-teal-200">
              Viewing shared data for {selectedMember.name} · Read-only access limited to enabled categories.
            </div>
          )}
        </header>

        {/* Main Content */}
        <main className="flex-1 w-full max-w-6xl mx-auto px-4 lg:px-8 py-6 pb-24 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-[#111C21] border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 h-16"
        aria-label="Mobile navigation"
      >
        {mobilePrimary.map((id) => {
          const item = NAV_ITEMS.find((n) => n.id === id)!;
          const Icon = id === 'overview' ? Home : item.icon;
          const active = activePage === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                active ? 'text-teal-700 dark:text-teal-400' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            !mobilePrimary.includes(activePage) ? 'text-teal-700 dark:text-teal-400' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Menu className="w-5 h-5" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile More Drawer */}
      {moreOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-slate-900/50 flex items-end" role="dialog" aria-modal="true">
          <div className="w-full max-h-[80vh] overflow-y-auto rounded-t-2xl bg-white dark:bg-[#111C21] border-t border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between px-1">
              <span className="font-semibold text-base">All sections</span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Close menu"
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onNavigate(item.id);
                      setMoreOpen(false);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-3 rounded-xl text-sm font-medium text-left border ${
                      active
                        ? 'bg-teal-50 dark:bg-teal-950/50 border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  onToggleDemo();
                  setMoreOpen(false);
                }}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
              >
                {demoMode ? 'Exit demo' : 'Demo mode'}
              </button>
              <button
                type="button"
                onClick={onToggleTheme}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
              >
                {darkMode ? 'Light' : 'Dark'}
              </button>
              {userSignedIn && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onSignOut();
                  }}
                  className="px-3 py-2 text-xs font-medium rounded-lg text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/60"
                >
                  Sign out
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
