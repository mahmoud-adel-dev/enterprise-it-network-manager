'use client';

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { setupAction, type SetupState } from './actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ArrowLeft, Eye, EyeOff, Loader2, Server, ShieldCheck } from 'lucide-react';
import { useLanguage, LanguageToggle } from '@/lib/i18n/language-context';
import { ThemeToggle } from '@/components/layout/theme-toggle';

const initial: SetupState = {};

export function SetupForm() {
  const [state, action, pending] = useActionState(setupAction, initial);
  const [showPw, setShowPw] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const { lang } = useLanguage();
  const isAr = lang === 'ar';

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4 relative">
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

      <div className="w-full max-w-md pt-12">
        {/* Logo / Brand */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl overflow-hidden bg-[#0F172A] border border-primary/30 mb-4 shadow-lg">
            <img src="/logo.svg" alt="Enterprise IT Network Manager" className="w-16 h-16 object-contain" />
          </div>
          <h1 className="text-2xl font-bold text-foreground">Enterprise IT Network Manager</h1>
          <p className="text-muted-foreground text-sm mt-1">
            {isAr ? 'التهيئة الأولية للنظام — EIT Manager' : 'First-time Administrator Setup — EIT Manager'}
          </p>
        </div>

        <div className="bg-card border rounded-xl p-6 shadow-xl">
          <div className="mb-6">
            <h2 className="text-lg font-semibold">
              {isAr ? 'إنشاء حساب المسؤول الرئيسي' : 'Create Administrator Account'}
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              {isAr
                ? 'يمتلك هذا الحساب صلاحيات كاملة لإدارة المنصة. سيتم إغلاق شاشة الإعداد هذه نهائياً بعد إتمام الإنشاء.'
                : 'This account will have full access to the management platform. This setup screen will be permanently disabled after completion.'}
            </p>
          </div>

          <form action={action} className="space-y-4">
            {state.error && (
              <div className="rounded-lg bg-destructive/10 border border-destructive/20 px-4 py-3 text-sm text-destructive">
                {state.error}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="username">{isAr ? 'اسم المستخدم' : 'Username'}</Label>
              <Input
                id="username"
                name="username"
                placeholder="admin"
                autoComplete="username"
                aria-invalid={!!state.fieldErrors?.['username']}
                required
              />
              {state.fieldErrors?.['username'] && (
                <p className="text-xs text-destructive">{state.fieldErrors['username']}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="displayName">{isAr ? 'الاسم المعروض' : 'Display Name'}</Label>
              <Input
                id="displayName"
                name="displayName"
                placeholder={isAr ? 'مدير النظام' : 'System Administrator'}
                autoComplete="name"
                aria-invalid={!!state.fieldErrors?.['displayName']}
                required
              />
              {state.fieldErrors?.['displayName'] && (
                <p className="text-xs text-destructive">{state.fieldErrors['displayName']}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="password">{isAr ? 'كلمة المرور' : 'Password'}</Label>
              <div className="relative">
                <Input
                  id="password"
                  name="password"
                  type={showPw ? 'text' : 'password'}
                  placeholder={
                    isAr
                      ? '12 حرفاً على الأقل (أحرف كبيرة وصغيرة ورقم ورمز)'
                      : 'Min 12 chars, mixed case, number, special'
                  }
                  autoComplete="new-password"
                  aria-invalid={!!state.fieldErrors?.['password']}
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
              {state.fieldErrors?.['password'] && (
                <p className="text-xs text-destructive">{state.fieldErrors['password']}</p>
              )}
              <ul className="text-xs text-muted-foreground space-y-0.5 mt-1">
                <li>• {isAr ? '12 حرفاً على الأقل' : 'At least 12 characters'}</li>
                <li>• {isAr ? 'أحرف كبيرة وصغيرة (A-Z, a-z)' : 'Uppercase & lowercase letters'}</li>
                <li>• {isAr ? 'رقم ورمز خاص (!@#$)' : 'Number & special character'}</li>
              </ul>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="confirmPassword">{isAr ? 'تأكيد كلمة المرور' : 'Confirm Password'}</Label>
              <div className="relative">
                <Input
                  id="confirmPassword"
                  name="confirmPassword"
                  type={showConfirm ? 'text' : 'password'}
                  placeholder={isAr ? 'أعد إدخال كلمة المرور' : 'Repeat password'}
                  autoComplete="new-password"
                  aria-invalid={!!state.fieldErrors?.['confirmPassword']}
                  className={isAr ? 'pl-10' : 'pr-10'}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm(!showConfirm)}
                  className={`absolute top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground ${
                    isAr ? 'left-3' : 'right-3'
                  }`}
                  tabIndex={-1}
                  aria-label={showConfirm ? 'Hide password' : 'Show password'}
                >
                  {showConfirm ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              {state.fieldErrors?.['confirmPassword'] && (
                <p className="text-xs text-destructive">{state.fieldErrors['confirmPassword']}</p>
              )}
            </div>

            <Button type="submit" className="w-full mt-2" disabled={pending}>
              {pending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <ShieldCheck className="size-4" />
              )}
              <span>
                {pending
                  ? isAr ? 'جاري إنشاء الحساب…' : 'Creating account…'
                  : isAr ? 'إنشاء حساب المسؤول' : 'Create Administrator Account'}
              </span>
            </Button>
          </form>
        </div>

        <p className="text-center text-xs text-muted-foreground mt-4">
          {isAr
            ? 'منظومة إدارة نقاط النهاية والشبكات المؤسسية'
            : 'Enterprise Endpoint & Network Management Platform'}
        </p>
      </div>
    </div>
  );
}
