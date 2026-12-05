'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { useLanguage } from '@/lib/i18n/language-context';
import { saveAdConfig, testAdConnectionAction, triggerAdSync } from './actions';
import {
  BookUser,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  PlugZap,
  RefreshCcw,
  Settings,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { timeAgo } from '@/lib/utils';

interface AdConfigFormProps {
  initialConfig: {
    enabled: boolean;
    domainOrIp: string;
    domainFqdn: string;
    ldapEndpoint: string;
    useLdaps: boolean;
    baseDn: string;
    computerOu: string;
    username: string;
    connectionVerifiedAt: string | null;
    hasPassword: boolean;
  };
}

export function AdConfigForm({ initialConfig }: AdConfigFormProps) {
  const router = useRouter();
  const { lang } = useLanguage();
  const isAr = lang === 'ar';

  const [enabled, setEnabled] = useState(initialConfig.enabled);
  const [domainOrIp, setDomainOrIp] = useState(initialConfig.domainOrIp);
  const [username, setUsername] = useState(initialConfig.username);
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [useLdaps, setUseLdaps] = useState(initialConfig.useLdaps);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [domainFqdn, setDomainFqdn] = useState(initialConfig.domainFqdn);
  const [ldapEndpoint, setLdapEndpoint] = useState(initialConfig.ldapEndpoint);
  const [baseDn, setBaseDn] = useState(initialConfig.baseDn);
  const [computerOu, setComputerOu] = useState(initialConfig.computerOu);

  const [isSaving, startSaving] = useTransition();
  const [isTesting, startTesting] = useTransition();
  const [isSyncing, startSyncing] = useTransition();

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const buildFormData = () => {
    const fd = new FormData();
    if (enabled) fd.set('enabled', 'on');
    if (useLdaps) fd.set('useLdaps', 'on');
    fd.set('domainOrIp', domainOrIp);
    fd.set('username', username);
    fd.set('password', password);
    fd.set('domainFqdn', domainFqdn);
    fd.set('ldapEndpoint', ldapEndpoint);
    fd.set('baseDn', baseDn);
    fd.set('computerOu', computerOu);
    return fd;
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    startSaving(async () => {
      const res = await saveAdConfig(buildFormData());
      if (res.success) {
        if (res.discoveredBaseDn && !baseDn) setBaseDn(res.discoveredBaseDn);
        if (res.discoveredDomainFqdn && !domainFqdn) setDomainFqdn(res.discoveredDomainFqdn);
        setPassword('');
        setFeedback({
          type: 'success',
          text: isAr
            ? 'تم حفظ بيانات الدومين وحساب المدير وتشفيرها بنجاح.'
            : 'Active Directory domain and administrator credentials saved securely.',
        });
        router.refresh();
      } else {
        setFeedback({
          type: 'error',
          text: res.error || (isAr ? 'تعذر حفظ الإعدادات.' : 'Failed to save configuration.'),
        });
      }
    });
  };

  const handleTest = () => {
    setFeedback(null);
    startTesting(async () => {
      const res = await testAdConnectionAction(buildFormData());
      if (res.success) {
        if (res.discoveredBaseDn) setBaseDn(res.discoveredBaseDn);
        if (res.discoveredDomainFqdn) setDomainFqdn(res.discoveredDomainFqdn);
        setFeedback({
          type: 'success',
          text: isAr
            ? `تم الاتصال بسيرفر الدومين بنجاح${res.discoveredBaseDn ? ` (${res.discoveredBaseDn})` : ''}.`
            : `Connected to Domain Controller successfully${res.discoveredBaseDn ? ` (${res.discoveredBaseDn})` : ''}.`,
        });
        router.refresh();
      } else {
        setFeedback({
          type: 'error',
          text: res.error || (isAr ? 'فشل الاتصال بسيرفر الدومين.' : 'Failed to connect to Domain Controller.'),
        });
      }
    });
  };

  const handleSync = () => {
    setFeedback(null);
    startSyncing(async () => {
      try {
        const res = await triggerAdSync();
        if (res.success) {
          setFeedback({
            type: 'success',
            text: isAr
              ? `اكتملت المزامنة: ${res.result.added} جهاز مضاف، ${res.result.updated} جهاز محدث.`
              : `AD Sync complete: ${res.result.added} added, ${res.result.updated} updated.`,
          });
          router.refresh();
        }
      } catch (err) {
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : isAr ? 'فشلت المزامنة.' : 'AD sync failed.',
        });
      }
    });
  };

  return (
    <div className="w-full space-y-6 px-4 md:px-6 xl:px-8 2xl:px-10 py-6 max-w-6xl">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <BookUser className="size-6 text-primary" />
          {isAr ? 'الربط مع الدليل النشط (Active Directory)' : 'Active Directory Integration'}
        </h1>
        <p className="text-muted-foreground text-sm mt-1">
          {isAr
            ? 'أدخل اسم الدومين أو عنوان الـ IP مع حساب المدير وكلمة المرور لمنح المنظومة صلاحية إدارة الأجهزة والمزامنة الكاملة.'
            : 'Enter your Domain Name or DC IP along with Administrator credentials for full AD management and computer sync.'}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Status Column */}
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {isAr ? 'حالة الربط والمزامنة' : 'Integration Status'}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3.5 text-sm">
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{isAr ? 'التفعيل' : 'Status'}</span>
                {initialConfig.enabled ? (
                  <Badge variant="success" className="gap-1">
                    <CheckCircle2 className="size-3" /> {isAr ? 'مُفعّل' : 'Enabled'}
                  </Badge>
                ) : (
                  <Badge variant="secondary">{isAr ? 'معطل' : 'Disabled'}</Badge>
                )}
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{isAr ? 'الاتصال' : 'Connection'}</span>
                {initialConfig.connectionVerifiedAt ? (
                  <span className="text-emerald-500 font-semibold">
                    {isAr ? 'تم التحقق' : 'Verified'}
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    {isAr ? 'لم يتم التحقق' : 'Not Verified'}
                  </span>
                )}
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{isAr ? 'آخر تحقق' : 'Last Verified'}</span>
                <span className="text-xs text-muted-foreground">
                  {initialConfig.connectionVerifiedAt
                    ? timeAgo(new Date(initialConfig.connectionVerifiedAt))
                    : isAr ? 'أبداً' : 'Never'}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-muted-foreground">{isAr ? 'كلمة المرور' : 'Credentials'}</span>
                <span className="text-xs font-medium text-foreground">
                  {initialConfig.hasPassword
                    ? isAr ? 'محفوظة (AES-256)' : 'Encrypted (AES-256)'
                    : isAr ? 'غير محددة' : 'Not Set'}
                </span>
              </div>
            </CardContent>
            <CardFooter className="bg-muted/30 pt-4 flex-col items-stretch gap-2">
              <Button
                type="button"
                variant="outline"
                className="w-full gap-2"
                disabled={!initialConfig.enabled || isSyncing}
                onClick={handleSync}
              >
                {isSyncing ? <Loader2 className="size-4 animate-spin" /> : <RefreshCcw className="size-4" />}
                {isAr ? 'مزامنة أجهزة الدومين الآن' : 'Run AD Sync Now'}
              </Button>
            </CardFooter>
          </Card>

          <div className="rounded-xl bg-primary/5 border border-primary/20 p-4 text-sm space-y-2">
            <h4 className="font-semibold flex items-center gap-2 text-primary">
              <ShieldCheck className="size-4" />
              {isAr ? 'صلاحيات المدير الكاملة والأمان' : 'Full Admin Access & Security'}
            </h4>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {isAr
                ? 'تُحفظ كلمة مرور مدير الدومين مشفرة محلياً بخوارزمية AES-256-GCM داخل قاعدة البيانات ولا يتم عرضها مرة أخرى، ليتمكن النظام من المزامنة وإدارة الأسطول بكامل الصلاحيات.'
                : 'Domain administrator credentials are encrypted at rest with AES-256-GCM and never exposed back to the browser.'}
            </p>
          </div>
        </div>

        {/* Simplified Main Form */}
        <div className="lg:col-span-2">
          <Card>
            <form onSubmit={handleSave}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Settings className="size-5 text-primary" />
                  {isAr ? 'بيانات الاتصال بالدومين' : 'Domain Connection Settings'}
                </CardTitle>
                <CardDescription>
                  {isAr
                    ? 'إعداد مبسط: أدخل اسم الدومين أو IP الخادم، واسم المدير، وكلمة المرور.'
                    : 'Quick setup: enter your Domain Name or DC IP, Administrator username, and password.'}
                </CardDescription>
              </CardHeader>

              <CardContent className="space-y-5">
                {feedback && (
                  <div
                    className={`p-3.5 rounded-lg border text-sm flex items-center gap-2 ${
                      feedback.type === 'success'
                        ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
                        : 'bg-destructive/10 border-destructive/25 text-destructive'
                    }`}
                  >
                    {feedback.type === 'success' ? (
                      <CheckCircle2 className="size-4 shrink-0" />
                    ) : (
                      <AlertCircle className="size-4 shrink-0" />
                    )}
                    <span>{feedback.text}</span>
                  </div>
                )}

                <label className="flex items-center gap-2.5 p-3.5 border rounded-xl bg-muted/20 cursor-pointer">
                  <input
                    type="checkbox"
                    id="enabled"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="size-4 rounded border-input text-primary focus:ring-primary"
                  />
                  <div>
                    <div className="font-semibold text-sm text-foreground">
                      {isAr ? 'تفعيل التكامل مع Active Directory' : 'Enable Active Directory Integration'}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {isAr
                        ? 'السماح بمزامنة الأجهزة وإدارة الانضمام للدومين'
                        : 'Allow automatic computer discovery and domain operations'}
                    </div>
                  </div>
                </label>

                {/* 3 Simple Required Fields */}
                <div className="space-y-1.5">
                  <Label htmlFor="domainOrIp">
                    {isAr ? 'اسم الدومين أو عنوان IP لسيرفر الدومين *' : 'Domain Name or Domain Controller IP *'}
                  </Label>
                  <Input
                    id="domainOrIp"
                    value={domainOrIp}
                    onChange={(e) => setDomainOrIp(e.target.value)}
                    placeholder="corp.local  أو  192.168.1.10"
                    className="font-mono text-sm"
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    {isAr
                      ? 'يكفي كتابة اسم النطاق (مثل corp.local) أو عنوان IP المباشر للـ Domain Controller، وسيتم استخراج Base DN تلقائياً.'
                      : 'Enter a domain FQDN (e.g. corp.local) or DC IP (e.g. 192.168.1.10). Base DN is resolved automatically.'}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="username">
                      {isAr ? 'اسم المستخدم المدير (Admin) *' : 'Administrator Username *'}
                    </Label>
                    <Input
                      id="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Administrator  أو  admin@corp.local"
                      className="font-mono text-sm"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="password">
                      {isAr ? 'كلمة مرور المدير *' : 'Administrator Password *'}
                    </Label>
                    <div className="relative">
                      <Input
                        id="password"
                        type={showPw ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={
                          initialConfig.hasPassword
                            ? isAr ? '•••••••• (محفوظة — اتركها كما هي للإبقاء)' : '•••••••• (saved — leave blank to keep)'
                            : isAr ? 'أدخل كلمة مرور المدير' : 'Enter administrator password'
                        }
                        className={`font-mono text-sm ${isAr ? 'pl-10' : 'pr-10'}`}
                        required={!initialConfig.hasPassword}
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
                </div>

                <label className="flex items-center gap-2.5 text-xs text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useLdaps}
                    onChange={(e) => setUseLdaps(e.target.checked)}
                    className="size-4 rounded border-input text-primary focus:ring-primary"
                  />
                  <span>
                    {isAr
                      ? 'استخدام اتصال مشفر LDAPS (منفذ 636) — أزل التحديد إذا كان سيرفر الدومين الداخلي يعمل عبر LDAP القياسي (منفذ 389)'
                      : 'Use encrypted LDAPS (port 636) — uncheck for standard internal LAN LDAP (port 389)'}
                  </span>
                </label>

                {/* Collapsible Advanced Settings */}
                <div className="border-t pt-4">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced(!showAdvanced)}
                    className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {showAdvanced ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                    <span>
                      {isAr
                        ? 'إعدادات متقدمة اختيارية (Base DN / Computer OU / Endpoint)'
                        : 'Optional Advanced Settings (Base DN / Computer OU / Endpoint)'}
                    </span>
                  </button>

                  {showAdvanced && (
                    <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-muted/20 border">
                      <div className="space-y-1.5">
                        <Label htmlFor="domainFqdn" className="text-xs">
                          {isAr ? 'اسم الدومين (FQDN)' : 'Domain FQDN'}
                        </Label>
                        <Input
                          id="domainFqdn"
                          value={domainFqdn}
                          onChange={(e) => setDomainFqdn(e.target.value)}
                          placeholder="corp.local"
                          className="font-mono text-xs"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="ldapEndpoint" className="text-xs">
                          {isAr ? 'عنوان LDAP المخصص' : 'Custom LDAP Endpoint'}
                        </Label>
                        <Input
                          id="ldapEndpoint"
                          value={ldapEndpoint}
                          onChange={(e) => setLdapEndpoint(e.target.value)}
                          placeholder={useLdaps ? 'ldaps://192.168.1.10:636' : 'ldap://192.168.1.10:389'}
                          className="font-mono text-xs"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="baseDn" className="text-xs">Base DN</Label>
                        <Input
                          id="baseDn"
                          value={baseDn}
                          onChange={(e) => setBaseDn(e.target.value)}
                          placeholder="DC=corp,DC=local"
                          className="font-mono text-xs"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="computerOu" className="text-xs">
                          {isAr ? 'مسار OU للأجهزة (اختياري)' : 'Default Computer OU (Optional)'}
                        </Label>
                        <Input
                          id="computerOu"
                          value={computerOu}
                          onChange={(e) => setComputerOu(e.target.value)}
                          placeholder="OU=Workstations,DC=corp,DC=local"
                          className="font-mono text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </CardContent>

              <CardFooter className="flex flex-wrap justify-between gap-3 border-t pt-5 bg-muted/10 rounded-b-xl">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleTest}
                  disabled={isTesting || isSaving}
                  className="gap-2"
                >
                  {isTesting ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
                  {isAr ? 'اختبار الاتصال' : 'Test Connection'}
                </Button>

                <Button type="submit" disabled={isSaving || isTesting} className="gap-2">
                  {isSaving ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
                  {isAr ? 'حفظ الإعدادات' : 'Save Configuration'}
                </Button>
              </CardFooter>
            </form>
          </Card>
        </div>
      </div>
    </div>
  );
}

