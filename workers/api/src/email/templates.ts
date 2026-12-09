import {
  AUTH_MANAGED_TEMPLATE_CODES,
  DEFERRED_BILLING_TEMPLATE_CODES,
  ESSENTIAL_TEMPLATE_CODES,
  type EmailRenderOptions,
  type EssentialTemplateCode,
  type RenderedEmail,
} from './types.ts';

const DEFAULT_ACCOUNT_WEB_URL = 'https://classtime.kr';
const SUPPORT_EMAIL = 'support@classtime.kr';

export interface SupabaseAuthTemplateSpec {
  code: (typeof AUTH_MANAGED_TEMPLATE_CODES)[number];
  subjectKo: string;
  tokenHashPath: string;
  summaryKo: string;
}

/**
 * Reference specification for Supabase Auth Custom SMTP templates (Dashboard -> Authentication -> Email Templates).
 * Worker never sends these directly; keeping them documented here ensures Auth & Worker responsibilities stay separate.
 */
export const SUPABASE_AUTH_TEMPLATE_SPECS: readonly SupabaseAuthTemplateSpec[] = [
  {
    code: 'signup_confirm',
    subjectKo: '[ClassTime] 회원가입 이메일 주소를 확인해 주세요',
    tokenHashPath: '/auth/confirm/?token_hash={{ .TokenHash }}&type=signup',
    summaryKo: '회원가입 시 이메일 소유 확인 (1회용 token_hash, 짧은 만료)',
  },
  {
    code: 'password_reset',
    subjectKo: '[ClassTime] 비밀번호 재설정 안내',
    tokenHashPath: '/auth/confirm/?token_hash={{ .TokenHash }}&type=recovery',
    summaryKo: '비밀번호 재설정 링크 발송 (1회용 token_hash, 짧은 만료)',
  },
  {
    code: 'email_change',
    subjectKo: '[ClassTime] 새 이메일 주소 확인',
    tokenHashPath: '/auth/confirm/?token_hash={{ .TokenHash }}&type=email_change',
    summaryKo: '이메일 주소 변경 확인 (1회용 token_hash)',
  },
];

interface TemplateCopy {
  category: string;
  subject: string;
  heading: string;
  lead: string;
  body: string;
  ctaLabel: string;
  defaultCtaPath: string;
  footerNote: string;
}

const TEMPLATE_COPY: Record<EssentialTemplateCode, TemplateCopy> = {
  security_alert: {
    category: '계정 보안 알림',
    subject: '[ClassTime] 계정에 중요한 보안 변경이 있었습니다',
    heading: '계정 보안 변경 안내',
    lead: '회원님의 ClassTime 계정에서 비밀번호 변경, 전체 기기 로그아웃 또는 주요 보안 설정 변경이 확인되었습니다.',
    body: '본인이 직접 요청한 작업이 아니라면 즉시 웹 계정 페이지에서 비밀번호를 재설정하고 모든 기기에서 로그아웃해 주세요.',
    ctaLabel: '계정 보안 확인하기',
    defaultCtaPath: '/recover/',
    footerNote: '이 메일은 계정 보안을 위해 발송되는 필수 알림입니다.',
  },
  service_notice: {
    category: '서비스 공지',
    subject: '[ClassTime] 서비스 운영 및 점검 안내',
    heading: 'ClassTime 서비스 안내',
    lead: 'ClassTime 온라인 서비스 이용과 관련된 중요 공지 사항이 등록되었습니다.',
    body: '자세한 일정과 영향 범위는 ClassTime 계정 페이지 또는 공지 안내 화면에서 확인하실 수 있습니다.',
    ctaLabel: '안내 페이지 열기',
    defaultCtaPath: '/',
    footerNote: '이 메일은 서비스 운영에 필요한 주요 공지 전달을 위해 발송되었습니다.',
  },
  account_deletion_received: {
    category: '계정 관리',
    subject: '[ClassTime] 회원 탈퇴 요청이 접수되었습니다',
    heading: '회원 탈퇴 요청 접수 안내',
    lead: 'ClassTime 계정 삭제(회원 탈퇴) 요청이 정상적으로 접수되었습니다.',
    body: '처리 상태 및 데이터 삭제 일정은 웹 계정 페이지에서 확인할 수 있습니다. 로컬 수업 파일(.classtime, .classworkspace)은 사용자 PC에 그대로 유지됩니다.',
    ctaLabel: '요청 상태 확인하기',
    defaultCtaPath: '/delete/',
    footerNote: '본인이 요청하지 않았다면 즉시 고객 지원으로 문의해 주세요.',
  },
  lesson_published: {
    category: '수업 알림',
    subject: '[ClassTime] 새로운 온라인 수업이 게시되었습니다',
    heading: '새 온라인 수업 게시 안내',
    lead: '참여 중인 ClassTime 수업 공간에 새로운 수업이 게시되었습니다.',
    body: 'ClassTime Student 앱을 열어 최신 수업 내용을 내려받고 학습을 시작하세요. 개인정보 보호를 위해 수업 제목과 문제 내용은 메일에 포함되지 않습니다.',
    ctaLabel: 'ClassTime 안내 보기',
    defaultCtaPath: '/',
    footerNote: '수업 내용과 제출 현황은 ClassTime 앱에서만 확인할 수 있습니다.',
  },
  feedback_posted: {
    category: '수업 알림',
    subject: '[ClassTime] 제출한 과제에 새 피드백이 등록되었습니다',
    heading: '새 피드백 등록 안내',
    lead: '제출하신 과제에 교사의 피드백 또는 공식 채점 결과가 등록되었습니다.',
    body: '점수와 세부 피드백은 개인정보 보호를 위해 메일에 표시되지 않습니다. ClassTime Student 앱에서 직접 확인해 주세요.',
    ctaLabel: 'ClassTime 앱 안내 보기',
    defaultCtaPath: '/',
    footerNote: '세부 채점 결과와 코드 내역은 ClassTime 앱에서 확인하세요.',
  },
  resubmission_requested: {
    category: '수업 알림',
    subject: '[ClassTime] 과제 재제출 요청이 도착했습니다',
    heading: '과제 재제출 요청 안내',
    lead: '제출하신 과제에 대해 교사가 재제출을 요청했습니다.',
    body: 'ClassTime Student 앱에서 안내된 확인 사항을 살펴보고 과제를 다시 제출해 주세요. 코드 본문과 점수는 메일에 포함되지 않습니다.',
    ctaLabel: 'ClassTime 앱 안내 보기',
    defaultCtaPath: '/',
    footerNote: '재제출 기한과 세부 안내는 ClassTime 앱에서 확인하세요.',
  },
};

export function isEssentialTemplateCode(code: string): code is EssentialTemplateCode {
  return (ESSENTIAL_TEMPLATE_CODES as readonly string[]).includes(code);
}

export function isDeferredBillingTemplateCode(code: string): boolean {
  return (DEFERRED_BILLING_TEMPLATE_CODES as readonly string[]).includes(code);
}

export function isAuthManagedTemplateCode(code: string): boolean {
  return (AUTH_MANAGED_TEMPLATE_CODES as readonly string[]).includes(code);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveSafeBaseUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_ACCOUNT_WEB_URL;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) return DEFAULT_ACCOUNT_WEB_URL;
    if (parsed.protocol === 'https:') {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    }
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    }
  } catch {
    return DEFAULT_ACCOUNT_WEB_URL;
  }
  return DEFAULT_ACCOUNT_WEB_URL;
}

function resolveSafeCtaUrl(baseUrl: string, ctaPath: string): string {
  const safePath = ctaPath.startsWith('/') && !ctaPath.startsWith('//') ? ctaPath : '/';
  return new URL(safePath, `${baseUrl}/`).toString();
}

/**
 * Pure Korean HTML + plain-text renderer for Phase 7A essential emails.
 * Never accepts or interpolates student code, scores, raw tokens, or email addresses.
 */
export function renderEssentialEmail(
  templateCode: string,
  options: EmailRenderOptions = {},
): RenderedEmail {
  if (isDeferredBillingTemplateCode(templateCode)) {
    throw new Error(`Deferred billing email template disabled: ${templateCode}`);
  }
  if (isAuthManagedTemplateCode(templateCode)) {
    throw new Error(`Auth email template must be sent by Supabase Auth: ${templateCode}`);
  }
  if (!isEssentialTemplateCode(templateCode)) {
    throw new Error(`Unsupported email template: ${templateCode}`);
  }

  const copy = TEMPLATE_COPY[templateCode];
  const baseUrl = resolveSafeBaseUrl(options.accountWebUrl);
  const ctaUrl = resolveSafeCtaUrl(baseUrl, options.ctaPath ?? copy.defaultCtaPath);

  const safeCategory = escapeHtml(copy.category);
  const safeHeading = escapeHtml(copy.heading);
  const safeLead = escapeHtml(copy.lead);
  const safeBody = escapeHtml(copy.body);
  const safeCtaLabel = escapeHtml(copy.ctaLabel);
  const safeCtaUrl = escapeHtml(ctaUrl);
  const safeFooterNote = escapeHtml(copy.footerNote);
  const safeSupport = escapeHtml(SUPPORT_EMAIL);

  const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(copy.subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f6f9;font-family:'Pretendard','Malgun Gothic','Apple SD Gothic Neo',sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4f6f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:24px 28px 16px;border-bottom:1px solid #f1f5f9;">
              <div style="font-size:13px;font-weight:700;color:#2563eb;letter-spacing:0.02em;">ClassTime · ${safeCategory}</div>
              <h1 style="margin:8px 0 0;font-size:20px;line-height:1.4;color:#0f172a;">${safeHeading}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 28px;">
              <p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#1f2937;">${safeLead}</p>
              <p style="margin:0 0 24px;font-size:14px;line-height:1.65;color:#4b5563;">${safeBody}</p>
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="border-radius:8px;background-color:#2563eb;">
                    <a href="${safeCtaUrl}" style="display:inline-block;padding:12px 20px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">${safeCtaLabel}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#f8fafc;border-top:1px solid #f1f5f9;font-size:12px;line-height:1.6;color:#64748b;">
              <p style="margin:0 0 6px;">${safeFooterNote}</p>
              <p style="margin:0;">문의: <a href="mailto:${safeSupport}" style="color:#2563eb;text-decoration:none;">${safeSupport}</a> · 링크가 열리지 않으면 다음 주소를 복사해 주세요: ${safeCtaUrl}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `[ClassTime · ${copy.category}]`,
    copy.heading,
    '',
    copy.lead,
    copy.body,
    '',
    `${copy.ctaLabel}: ${ctaUrl}`,
    '',
    copy.footerNote,
    `문의: ${SUPPORT_EMAIL}`,
  ].join('\n');

  return {
    subject: copy.subject,
    html,
    text,
  };
}
