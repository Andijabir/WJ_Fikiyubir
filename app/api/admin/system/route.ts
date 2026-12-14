import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { authenticateAdmin } from '@/lib/wjf/auth';
import { checkPostgresStatus, getDataDir } from '@/lib/wjf/store';
import { WJF_RELEASE_STAGE, WJF_STUDIO_VERSION } from '@/lib/wjf/version';

export const dynamic = 'force-dynamic';

function measureDirectoryBytes(dirPath: string): number {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += measureDirectoryBytes(fullPath);
      } else if (entry.isFile()) {
        total += fs.statSync(fullPath).size;
      }
    }
  } catch {
    // ignore inaccessible paths
  }
  return total;
}

export async function GET(req: NextRequest) {
  const admin = authenticateAdmin(req);
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const cpus = os.cpus();
  const totalMemBytes = os.totalmem();
  const freeMemBytes = os.freemem();
  const usedMemBytes = totalMemBytes - freeMemBytes;
  const procMem = process.memoryUsage();
  const loadAvg = os.loadavg();

  const dataDir = getDataDir();
  const wjfUsedBytes = measureDirectoryBytes(dataDir);

  let diskTotalBytes = 0;
  let diskFreeBytes = 0;
  try {
    const fsStats = fs.statfsSync(dataDir);
    diskTotalBytes = fsStats.blocks * fsStats.bsize;
    diskFreeBytes = fsStats.bfree * fsStats.bsize;
  } catch {
    // ignore if unavailable
  }

  const postgres = await checkPostgresStatus();

  return NextResponse.json(
    {
      hostname: os.hostname(),
      wjfVersion: WJF_STUDIO_VERSION,
      releaseStage: WJF_RELEASE_STAGE,
      platform: `${os.type()} ${os.release()} (${os.arch()})`,
      nodeVersion: process.version,
      systemUptimeSec: Math.floor(os.uptime()),
      processUptimeSec: Math.floor(process.uptime()),
      cpuCount: cpus.length,
      cpuModel: cpus[0]?.model ?? 'Unknown CPU',
      loadAvg: loadAvg.map((v) => Number(v.toFixed(2))),
      memory: {
        totalBytes: totalMemBytes,
        usedBytes: usedMemBytes,
        freeBytes: freeMemBytes,
        usedPercent: Math.round((usedMemBytes / Math.max(1, totalMemBytes)) * 100),
        processRssBytes: procMem.rss,
        processHeapUsedBytes: procMem.heapUsed,
      },
      disk: {
        dataDir,
        wjfUsedBytes,
        totalBytes: diskTotalBytes,
        freeBytes: diskFreeBytes,
        usedPercent:
          diskTotalBytes > 0
            ? Math.round(((diskTotalBytes - diskFreeBytes) / diskTotalBytes) * 100)
            : 0,
      },
      postgres,
      timestamp: new Date().toISOString(),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
