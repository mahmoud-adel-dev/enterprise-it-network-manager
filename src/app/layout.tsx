import type { Metadata } from 'next';
import Script from 'next/script';
import { LanguageProvider } from '@/lib/i18n/language-context';
import './fonts/local-fonts.css';
import './globals.css';

export const metadata: Metadata = {
  title: 'Enterprise IT Network Manager',
  description: 'Self-Contained Enterprise IT Infrastructure & Endpoint Management Platform',
  icons: {
    icon: [
      { url: '/favicon.ico' },
      { url: '/logo.svg', type: 'image/svg+xml' },
    ],
    apple: '/app.png',
  },
};

const initScript = `
  try {
    var savedTheme = localStorage.getItem('theme');
    if (savedTheme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }

    var savedLang = localStorage.getItem('lang') || 'ar';
    document.documentElement.lang = savedLang;
    document.documentElement.dir = savedLang === 'ar' ? 'rtl' : 'ltr';
  } catch (e) {}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <head>
        <Script
          id="theme-lang-init"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: initScript }}
        />
      </head>
      <body className="font-sans min-h-screen bg-background text-foreground antialiased">
        <LanguageProvider>
          {children}
        </LanguageProvider>
      </body>
    </html>
  );
}
