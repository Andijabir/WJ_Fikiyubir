'use client';

import { useState, type FormEvent } from 'react';
import { Trash2, UserPlus } from 'lucide-react';
import type { OverviewData } from './types';

interface AuthSectionProps {
  data: OverviewData;
  onAdminAction: (endpoint: string, body: unknown) => Promise<boolean>;
}

export default function AuthSection({ data, onAdminAction }: AuthSectionProps) {
  const [search, setSearch] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'user' | 'moderator' | 'admin'>('user');
  const [busy, setBusy] = useState(false);

  const [allowPublicSignup, setAllowPublicSignup] = useState(data.authPolicy.allowPublicSignup);
  const [requireEmailVerification, setRequireEmailVerification] = useState(
    data.authPolicy.requireEmailVerification
  );
  const [jwtExpiryHours, setJwtExpiryHours] = useState(data.authPolicy.jwtExpiryHours);
  const [minPasswordLength, setMinPasswordLength] = useState(data.authPolicy.minPasswordLength);

  const filteredUsers = data.appUsers.filter(
    (u) =>
      u.email.toLowerCase().includes(search.toLowerCase()) ||
      u.name.toLowerCase().includes(search.toLowerCase())
  );

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const ok = await onAdminAction('/api/admin/auth', {
      action: 'create_user',
      email,
      name,
      password,
      role,
    });
    setBusy(false);
    if (ok) {
      setEmail('');
      setName('');
      setPassword('');
    }
  }

  async function handleSavePolicy(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    await onAdminAction('/api/admin/auth', {
      action: 'update_policy',
      allowPublicSignup,
      requireEmailVerification,
      jwtExpiryHours,
      minPasswordLength,
    });
    setBusy(false);
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Create User */}
        <form
          onSubmit={handleCreateUser}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
        >
          <h2 className="font-display text-base font-semibold text-slate-900">
            Provision Application User
          </h2>
          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 mb-1">
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="member@app.com"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-teal-700"
            />
          </div>
          <div>
            <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700 mb-1">
              Display Name
            </label>
            <input
              id="auth-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Jane Doe"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-teal-700"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="auth-pass" className="block text-xs font-medium text-slate-700 mb-1">
                Password
              </label>
              <input
                id="auth-pass"
                type="password"
                required
                minLength={data.authPolicy.minPasswordLength}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 8 chars"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-teal-700"
              />
            </div>
            <div>
              <label htmlFor="auth-role" className="block text-xs font-medium text-slate-700 mb-1">
                Role
              </label>
              <select
                id="auth-role"
                value={role}
                onChange={(e) => setRole(e.target.value as 'user' | 'moderator' | 'admin')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-teal-700"
              >
                <option value="user">user</option>
                <option value="moderator">moderator</option>
                <option value="admin">admin</option>
              </select>
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
          >
            <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
            Create User
          </button>
        </form>

        {/* Auth Policies */}
        <form
          onSubmit={handleSavePolicy}
          className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Authentication Policy
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Controls public endpoints <span className="font-mono">/api/v1/auth/register</span> and <span className="font-mono">/api/v1/auth/login</span>.
              </p>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap"
            >
              Save Policy
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <label className="flex items-start gap-3 p-3 border border-slate-200 rounded-md cursor-pointer">
              <input
                type="checkbox"
                checked={allowPublicSignup}
                onChange={(e) => setAllowPublicSignup(e.target.checked)}
                className="mt-0.5 accent-teal-700"
              />
              <div>
                <span className="block text-sm font-medium text-slate-900">
                  Allow Public Registration
                </span>
                <span className="block text-xs text-slate-500">
                  Let static sites and clients register new accounts via API key.
                </span>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3 border border-slate-200 rounded-md cursor-pointer">
              <input
                type="checkbox"
                checked={requireEmailVerification}
                onChange={(e) => setRequireEmailVerification(e.target.checked)}
                className="mt-0.5 accent-teal-700"
              />
              <div>
                <span className="block text-sm font-medium text-slate-900">
                  Require Email Verification
                </span>
                <span className="block text-xs text-slate-500">
                  Require verification token check before issuing user JWT.
                </span>
              </div>
            </label>

            <div>
              <label
                htmlFor="jwt-expiry"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Token Lifetime (Hours)
              </label>
              <input
                id="jwt-expiry"
                type="number"
                min={1}
                max={720}
                value={jwtExpiryHours}
                onChange={(e) => setJwtExpiryHours(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label
                htmlFor="min-pass-len"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Minimum Password Length
              </label>
              <input
                id="min-pass-len"
                type="number"
                min={6}
                max={64}
                value={minPasswordLength}
                onChange={(e) => setMinPasswordLength(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
              />
            </div>
          </div>
        </form>
      </div>

      {/* User Directory */}
      <div className="bg-white border border-slate-200 rounded-lg">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold text-slate-900">
            User Directory ({filteredUsers.length})
          </h2>
          <input
            type="search"
            aria-label="Filter users by email or name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search email or name..."
            className="px-3 py-1.5 text-sm border border-slate-300 rounded-md w-full sm:w-64 focus:outline-none focus:border-teal-700"
          />
        </div>

        {filteredUsers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No application users match your search.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium">
                  <th className="py-2.5 px-4">Email & Name</th>
                  <th className="py-2.5 px-4">Role</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Created</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">{u.email}</div>
                      <div className="text-xs text-slate-500">{u.name}</div>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-700">{u.role}</td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`text-xs font-medium ${
                          u.status === 'active' ? 'text-green-700' : 'text-red-700'
                        }`}
                      >
                        {u.status === 'active' ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-500 tabular-nums">
                      {new Date(u.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-2.5 px-4 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() =>
                          onAdminAction('/api/admin/auth', {
                            action: 'toggle_status',
                            userId: u.id,
                          })
                        }
                        className="text-xs font-medium text-slate-700 hover:text-slate-900 underline"
                      >
                        {u.status === 'active' ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete user ${u.email}`}
                        onClick={() =>
                          onAdminAction('/api/admin/auth', {
                            action: 'delete_user',
                            userId: u.id,
                          })
                        }
                        className="inline-flex items-center p-1 text-slate-500 hover:text-red-700"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
