import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';

function isValidHttpsRepoUrl(value: string): boolean {
  if (!/^https:\/\/[a-zA-Z0-9.-]+(\/[a-zA-Z0-9._-]+)+(\.git)?$/.test(value)) {
    return false;
  }
  return !value.includes('..') && value.length <= 240;
}

function isValidBranchName(value: string): boolean {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,79}$/.test(value)) {
    return false;
  }
  return (
    !value.includes('..') &&
    !value.includes('//') &&
    !value.endsWith('/') &&
    !value.endsWith('.lock')
  );
}

export async function GET(req: NextRequest) {
  const repoParam = req.nextUrl.searchParams.get('repo')?.trim();
  if (repoParam !== undefined && (!repoParam || !isValidHttpsRepoUrl(repoParam))) {
    return NextResponse.json(
      { error: 'Invalid repo parameter: must be a valid https:// repository URL' },
      { status: 400 }
    );
  }

  const branchParam = req.nextUrl.searchParams.get('branch')?.trim();
  if (branchParam !== undefined && (!branchParam || !isValidBranchName(branchParam))) {
    return NextResponse.json(
      { error: 'Invalid branch parameter' },
      { status: 400 }
    );
  }

  const uninstallParam = req.nextUrl.searchParams.get('uninstall');
  if (uninstallParam !== null && uninstallParam !== '1' && uninstallParam !== '0') {
    return NextResponse.json(
      { error: 'Invalid uninstall parameter: expected 1 or 0' },
      { status: 400 }
    );
  }

  const updateParam = req.nextUrl.searchParams.get('update');
  if (updateParam !== null && updateParam !== '1' && updateParam !== '0') {
    return NextResponse.json(
      { error: 'Invalid update parameter: expected 1 or 0' },
      { status: 400 }
    );
  }

  const scriptPath = path.join(process.cwd(), 'public', 'install.sh');
  let content = '';
  if (fs.existsSync(scriptPath)) {
    content = fs.readFileSync(scriptPath, 'utf8');
  } else {
    content = '#!/usr/bin/env bash\necho "WJF installer"\n';
  }

  const origin = req.nextUrl.origin;
  let rendered = /^https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(origin)
    ? content.replaceAll('https://your-host/api/install.sh', `${origin}/api/install.sh`)
    : content;

  if (repoParam) {
    rendered = rendered.replace(
      'WJF_REPO_URL="${WJF_REPO_URL:-}"',
      () => `WJF_REPO_URL="\${WJF_REPO_URL:-${repoParam}}"`
    );
  }

  if (branchParam) {
    rendered = rendered.replace(
      'WJF_BRANCH="${WJF_BRANCH:-main}"',
      () => `WJF_BRANCH="\${WJF_BRANCH:-${branchParam}}"`
    );
  }

  if (uninstallParam === '1') {
    rendered = rendered.replace('ACTION="install"', () => 'ACTION="uninstall"');
  } else if (updateParam === '1') {
    rendered = rendered.replace('ACTION="install"', () => 'ACTION="update"');
  }

  const sha256 = crypto.createHash('sha256').update(rendered, 'utf8').digest('hex');

  if (req.nextUrl.searchParams.get('format') === 'sha256') {
    return new NextResponse(`${sha256}  install.sh\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Wjf-Script-Sha256': sha256,
      },
    });
  }

  return new NextResponse(rendered, {
    status: 200,
    headers: {
      'Content-Type': 'text/x-shellscript; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Wjf-Script-Sha256': sha256,
    },
  });
}
