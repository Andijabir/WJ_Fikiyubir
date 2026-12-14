import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { getState, saveState } from '@/lib/wjf/store';
import { runSafeTerminalCommand } from '@/lib/wjf/terminal';

export async function POST(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }
  const state = getState();

  if (body.action === 'create_session') {
    const name = String(body.name ?? '').trim() || `wjf-shell-${state.terminalSessions.length + 1}`;
    const session = {
      id: `term_${crypto.randomBytes(5).toString('hex')}`,
      name,
      cwd: '/srv/wjf',
      createdAt: new Date().toISOString(),
      history: [],
    };
    state.terminalSessions.push(session);
    saveState(state);
    return NextResponse.json({ ok: true, session });
  }

  if (body.action === 'rename_session') {
    const session = state.terminalSessions.find((s) => s.id === body.sessionId);
    if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    const name = String(body.name ?? '').trim();
    if (name) {
      session.name = name;
      saveState(state);
    }
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'delete_session') {
    if (state.terminalSessions.length <= 1) {
      return NextResponse.json(
        { error: 'At least one terminal session must remain active' },
        { status: 400 }
      );
    }
    state.terminalSessions = state.terminalSessions.filter((s) => s.id !== body.sessionId);
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'clear_session') {
    const session = state.terminalSessions.find((s) => s.id === body.sessionId);
    if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    session.history = [];
    saveState(state);
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'exec') {
    const session = state.terminalSessions.find((s) => s.id === body.sessionId);
    if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 });

    const command = String(body.command ?? '').trim();
    const res = runSafeTerminalCommand(command);

    if (res.clear) {
      session.history = [];
      saveState(state);
      return NextResponse.json({ ok: true, cleared: true });
    }

    const entry = {
      id: `cmd_${crypto.randomBytes(5).toString('hex')}`,
      command,
      output: res.output,
      exitCode: res.exitCode,
      timestamp: new Date().toISOString(),
    };
    session.history.push(entry);
    if (session.history.length > 100) {
      session.history = session.history.slice(-100);
    }
    saveState(state);
    return NextResponse.json({ ok: true, entry });
  }

  return NextResponse.json({ error: 'Unsupported terminal action' }, { status: 400 });
}
