# دليل التثبيت والنشر بدون إنترنت — Enterprise IT Network Manager

**الإصدار:** 2.0.0  
**الأنظمة المدعومة:** Windows 10 / Windows 11 / Windows Server 2016–2025 (معمارية 64-bit / x64)

---

## 1. التشغيل المستقل بدون إنترنت أو متطلبات تطوير
تم تصميم حزمتي التثبيت `Enterprise-IT-Network-Manager-Setup-x64.exe` و `EIT-Manager-Agent-Setup-x64.exe` لتعمل بشكل **ذاتي وكامل بدون الحاجة إلى اتصال بالإنترنت**. لا تتطلب الأجهزة المستهدفة تثبيت Node.js أو pnpm أو .NET SDK أو Python أو Git أو Visual C++ Build Tools.

تحتوي حزمة التثبيت الرئيسية على:
- تطبيق سطح المكتب المستقل المبني على Electron (`Enterprise IT Network Manager.exe`).
- بيئة تشغيل Node.js v24.19.0 (x64) ومكتبة SQLite الأصلية (`better-sqlite3`) ومكتبة التشفير `bcryptjs`.
- خادم Next.js المستقل (`server.js`) ومشغل المهام الخلفية (`scripts\worker.cjs`).
- الخطوط المحلية المدمجة (`Tajawal` و `Inter`) والأيقونات والرسوم بدون أي استدعاء خارجي.
- مشرف خدمة ويندوز `.NET 8` المستقل (`EITServiceHost.exe`).
- حزمة تثبيت عميل نقاط النهاية بدون إنترنت مدمجة داخل المجلد `resources\agent\EIT-Manager-Agent-Setup-x64.exe`.

---

## 2. تثبيت وحدة الإدارة المركزية / تطبيق سطح المكتب

1. انقل الملف `Enterprise-IT-Network-Manager-Setup-x64.exe` إلى جهاز مدير النظام أو الخادم.
2. شغّل المثبت بصلاحيات المسؤول (**Run as Administrator**). *(ملاحظة: الملفات التنفيذية في إصدار الإطلاق هذا غير موقّعة رقمياً بشهادة تجارية؛ في حال ظهور تحذير Windows SmartScreen اختر More info ثم Run anyway).*
3. اختر لغة المعالج (**العربية** أو **English**).
4. حدد مجلد التثبيت (الافتراضي: `C:\Program Files\Enterprise IT Network Manager`).
5. اختر **وضع النشر (Deployment Architecture)**:
   - **وضع وحدة تحكم سطح المكتب (Desktop Administration Console):** مناسب لمحطات عمل مديري الشبكة، حيث يشغّل الخادم والعميل الخلفي محلياً عند فتح التطبيق، ويخزن البيانات افتراضياً في `%LOCALAPPDATA%\EnterpriseITNetworkManager` (أو أي مسار تختاره في معالج التشغيل الأول).
   - **وضع خادم الإدارة المؤسسي (Enterprise Management Server Mode):** يُنشئ تلقائياً مفاتيح تشفير فريدة للجهاز داخل `%ProgramData%\EnterpriseITNetworkManager\config\.env.production`، ويهيئ قاعدة البيانات `endpoint-manager.sqlite` مع صلاحيات `NETWORK SERVICE`، ويسجل ويشغل خدمة ويندوز `EnterpriseITNetworkManagerService`.
6. افتح التطبيق من اختصار سطح المكتب وأكمل شاشة إنشاء حساب المدير الأول عبر `/setup`.

### التثبيت الصامت (Silent Installation)
```powershell
# التثبيت الصامت بوضع سطح المكتب:
.\Enterprise-IT-Network-Manager-Setup-x64.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /MODE=desktop

# التثبيت الصامت بوضع خادم ويندوز الدائم:
.\Enterprise-IT-Network-Manager-Setup-x64.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /MODE=server
```

---

## 3. تثبيت عميل نقاط النهاية (`EIT-Manager-Agent-Setup-x64.exe`)

تتوفر حزمة العميل مستقلة داخل `release\EIT-Manager-Agent-Setup-x64.exe` كما تتوفر داخل تثبيت البرنامج الرئيسي في:
`C:\Program Files\Enterprise IT Network Manager\resources\agent\EIT-Manager-Agent-Setup-x64.exe`

**ضمان الأمان:** لا يتم تضمين أي رمز تسجيل (Enrollment Token) أو كلمة مرور داخل حزمة التثبيت نهائياً.

### التثبيت التفاعلي على الجهاز:
1. شغّل `EIT-Manager-Agent-Setup-x64.exe` بصلاحيات المسؤول.
2. أدخل البيانات التالية:
   - **رابط خادم الإدارة:** مثل `https://it-manager.corp.local:3443/`
   - **بصمة شهادة الخادم (SHA-256):** *(اختياري ومستحسن عند استخدام HTTPS داخلي)*
   - **رمز التسجيل لمرة واحدة (One-Time Enrollment Token):** *(اختياري؛ يُحفظ محلياً في `%ProgramData%\EndpointManagementAgent\state\enrollment.token` فقط).*
3. يكمل المثبت تسجيل وتشغيل خدمة ويندوز `EndpointManagementAgent` مع سياسة إعادة التشغيل التلقائي عند الأعطال.

### النشر الصامت عبر الشبكة (GPO / PowerShell):
```powershell
.\EIT-Manager-Agent-Setup-x64.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART `
  /SERVERURL="https://it-manager.corp.local:3443/" `
  /PINSHA256="<OPTIONAL_CERT_SHA256>" `
  /TOKEN="<OPTIONAL_ONE_TIME_ENROLLMENT_TOKEN>"
```

---

## 4. مسارات البيانات الدائمة والترقية الآمنة وإزالة التثبيت

| المسار | الوظيفة |
| --- | --- |
| `%ProgramData%\EnterpriseITNetworkManager\database\endpoint-manager.sqlite` | قاعدة البيانات الرئيسية (وضع الخادم) |
| `%LOCALAPPDATA%\EnterpriseITNetworkManager\database\endpoint-manager.sqlite` | قاعدة البيانات الرئيسية (وضع سطح المكتب) |
| `...\config\.env.production` و `runtime.json` | مفاتيح التشفير الفريدة وإعدادات الشبكة |
| `...\backups\` | النسخ الاحتياطية التلقائية قبل الترقية والنسخ اليدوية |
| `...\logs\` | سجلات سطح المكتب والخادم والمهام الخلفية والخدمة |
| `%ProgramData%\EndpointManagementAgent\state\credentials.dat` | بيانات اعتماد العميل المشفرة عبر Windows DPAPI |

### الترقية الآمنة (Upgrades)
عند تشغيل نسخة أحدث من المثبت:
- يتم إيقاف الخدمة `EnterpriseITNetworkManagerService` وعمليات البرنامج داخل مجلد التثبيت بأمان.
- يتم أخذ نسخة احتياطية تلقائية لقاعدة البيانات داخل مجلد `backups\pre-upgrade-YYYYMMDD-HHMMSS.sqlite`.
- لا يتم استبدال قواعد البيانات أو مفاتيح التشفير أو ملفات الإعداد الحالية.

### إزالة التثبيت (Uninstallation)
تزيل عملية الحذف الخدمة والملفات التنفيذية من `Program Files` مع الإبقاء التلقائي على قواعد البيانات والمفاتيح والنسخ الاحتياطية والسجلات ما لم يوافق المدير صراحةً على حذفها من مربع التأكيد.
