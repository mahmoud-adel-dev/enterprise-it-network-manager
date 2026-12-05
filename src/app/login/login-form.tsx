'use client';

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { loginAction, type LoginState } from './actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ArrowLeft, Eye, EyeOff, Loader2, LogIn, Monitor } from 'lucide-react';
import { useLanguage, LanguageToggle } from '@/lib/i18n/language-context';
import { ThemeToggle } from '@/components/layout/theme-toggle';

interface LoginFormProps {
  setupComplete?: boolean;
}

const initial: LoginState = {};

export function LoginForm({ setupComplete }: LoginFormProps) {
  const [state, action, pending] = useActionState(loginAction, initial);
  const [showPw, setShowPw] = useState(false);
  const { lang } = useLanguage();

  const isAr = lang === 'ar';

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background p-4 relative">
      {/* Top navigation bar */}
      <div className="absolute top-4 inset-x-4 flex items-center justify-between max-w-5xl mx-auto">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card/80 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary/60 transition-colors"
        >
          <ArrowLeft className={`size-3.5 ${isAr ? 'rotate-180' : ''}`} />
          <span>{isAr ? 'الصفحة الرئيسية' : 'Back to Home'}</span>
        </Link>

        <div className="flex items-center gap-2">
          <LanguageToggle />
          <ThemeToggle />
        </div>
      </div>

      <div className="w-full max-w-sm">
        {/* Brand */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl overflow-hidden bg-[#0F172A] border border-primary/30 mb-4 shadow-lg">
            <img src="/logo.svg" alt="Enterprise IT Network Manager" className="w-16 h-16 object-contain" />
          </div>
          <h1 className="text-2xl font-bold text-foreground">Enterprise IT Network Manager</h1>
          <p className="text-muted-foreground text-sm mt-1">
            {isAr ? 'منظومة إدارة شبكات ونقاط نهاية المؤسسات (EIT Manager v2.0)' : 'EIT Manager — Enterprise Infrastructure Platform (v2.0)'}
          </p>
        </div>

        <div className="bg-card border rounded-xl p-6 shadow-xl">
          {setupComplete && (
            <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/20 px-4 py-3 text-sm text-emerald-600 dark:text-emerald-400 mb-4">
              {isAr ? '✓ تم إنشاء حساب المسؤول بنجاح. يرجى تسجيل الدخول.' : '✓ Administrator account created. Please sign in.'}
            </div>
          )}

          {state.error && (
            <div className="rounded-lg bg-destructive/10 border border-destructive/20 px-4 py-3 text-sm text-destructive mb-4">
              {state.error}
            </div>
          )}

          <form action={action} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="username">{isAr ? 'اسم المستخدم' : 'Username'}</Label>
              <Input
                id="username"
                name="username"
                placeholder={isAr ? 'أدخل اسم المستخدم' : 'Enter username'}
                autoComplete="username"
                autoFocus
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="password">{isAr ? 'كلمة المرور' : 'Password'}</Label>
              <div className="relative">
                <Input
                  id="password"
                  name="password"
                  type={showPw ? 'text' : 'password'}
                  placeholder={isAr ? 'أدخل كلمة المرور' : 'Enter password'}
                  autoComplete="current-password"
                  className={isAr ? 'pl-10' : 'pr-10'}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPw(!showPw)}
                  className={`absolute top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground ${
                    isAr ? 'left-3' : 'right-3'
                  }`}
                  tabIndex={-1}
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                >
                  {showPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </div>

            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <LogIn className={`size-4 ${isAr ? 'rotate-180' : ''}`} />
              )}
              <span>
                {pending
                  ? isAr ? 'جاري تسجيل الدخول…' : 'Signing in…'
                  : isAr ? 'تسجيل الدخول' : 'Sign In'}
              </span>
            </Button>
          </form>
        </div>

        <p className="text-center text-xs text-muted-foreground mt-4">
          {isAr
            ? 'للمصرح لهم فقط. يتم تسجيل وحفظ كافة محاولات الدخول في سجلات التدقيق الأمني.'
            : 'Authorized personnel only. All access is logged.'}
        </p>
      </div>
    </div>
  );
}
