import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export async function GET(req: NextRequest) {
  const scriptPath = path.join(process.cwd(), 'public', 'install.sh');
  let content = '';
  if (fs.existsSync(scriptPath)) {
    content = fs.readFileSync(scriptPath, 'utf8');
  } else {
    content = '#!/usr/bin/env bash\necho "WJF installer"\n';
  }

  const origin = req.nextUrl.origin;
  let rendered = content.replaceAll('https://your-host/api/install.sh', `${origin}/api/install.sh`);

  const repoParam = req.nextUrl.searchParams.get('repo')?.trim();
  if (repoParam && /^[a-zA-Z0-9._:/@-]{4,240}$/.test(repoParam)) {
    rendered = rendered.replace('WJF_REPO_URL="${WJF_REPO_URL:-}"', `WJF_REPO_URL="${'${WJF_REPO_URL:-'}${repoParam}}"`);
  }

  const branchParam = req.nextUrl.searchParams.get('branch')?.trim();
  if (branchParam && /^[a-zA-Z0-9._/-]{1,80}$/.test(branchParam)) {
    rendered = rendered.replace('WJF_BRANCH="${WJF_BRANCH:-main}"', `WJF_BRANCH="${'${WJF_BRANCH:-'}${branchParam}}"`);
  }

  if (req.nextUrl.searchParams.get('uninstall') === '1') {
    rendered = rendered.replace('ACTION="install"', 'ACTION="uninstall"');
  }

  return new NextResponse(rendered, {
    status: 200,
    headers: {
      'Content-Type': 'text/x-shellscript; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
