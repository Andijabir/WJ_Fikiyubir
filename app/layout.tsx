import type {Metadata} from 'next';
import {Plus_Jakarta_Sans, DM_Sans, JetBrains_Mono} from 'next/font/google';
import './globals.css';

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-plus-jakarta',
});

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-dm-sans',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-jetbrains-mono',
});

export const metadata: Metadata = {
  title: 'WJ_Fikiyubir (WJF) — Self-Hosted BaaS Console',
  description:
    'Self-hosted Backend-as-a-Service with PostgreSQL, object storage, auth, functions, gateway routing, MCP bridge, terminal, and server monitoring.',
  openGraph: {
    title: 'WJ_Fikiyubir (WJF) — Self-Hosted BaaS Console',
    description:
      'Self-hosted Backend-as-a-Service with PostgreSQL, object storage, auth, functions, gateway routing, MCP bridge, terminal, and server monitoring.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'WJ_Fikiyubir (WJF) — Self-Hosted BaaS Console',
    description:
      'Self-hosted Backend-as-a-Service with PostgreSQL, object storage, auth, functions, gateway routing, MCP bridge, terminal, and server monitoring.',
  },
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html
      lang="en"
      className={`${plusJakarta.variable} ${dmSans.variable} ${jetbrainsMono.variable}`}
    >
      <body suppressHydrationWarning className="min-h-screen bg-slate-50 text-slate-900">
        {children}
      </body>
    </html>
  );
}
