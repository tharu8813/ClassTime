import { describe, expect, it } from 'vitest';
import {
  renderEssentialEmail,
  SUPABASE_AUTH_TEMPLATE_SPECS,
} from '../../src/email/templates.ts';
import {
  AUTH_MANAGED_TEMPLATE_CODES,
  DEFERRED_BILLING_TEMPLATE_CODES,
  ESSENTIAL_TEMPLATE_CODES,
} from '../../src/email/types.ts';

describe('essential email templates', () => {
  it('renders all 6 essential Korean templates with HTML and text versions', () => {
    for (const code of ESSENTIAL_TEMPLATE_CODES) {
      const rendered = renderEssentialEmail(code, {
        accountWebUrl: 'https://account.classtime.kr',
      });
      expect(rendered.subject).toMatch(/\[ClassTime\]/);
      expect(rendered.subject).toMatch(/[가-힣]/);
      expect(rendered.html).toContain('<html lang="ko">');
      expect(rendered.html).toContain('https://account.classtime.kr/');
      expect(rendered.text).toContain('ClassTime');
      expect(rendered.text).toContain('https://account.classtime.kr/');
      // Never embed student code, numeric scores, or raw tokens.
      expect(rendered.html).not.toMatch(/token_hash|sb_secret_|\b\d+점\b/);
    }
  });

  it('rejects unsafe accountWebUrl schemes and credentials, falling back to default https origin', () => {
    const jsScheme = renderEssentialEmail('security_alert', {
      accountWebUrl: 'javascript:alert(1)',
    });
    expect(jsScheme.html).toContain('https://classtime.kr/recover/');
    expect(jsScheme.html).not.toContain('javascript:');

    const withCreds = renderEssentialEmail('service_notice', {
      accountWebUrl: 'https://user:secret@evil.example',
    });
    expect(withCreds.html).toContain('https://classtime.kr/');
    expect(withCreds.html).not.toContain('evil.example');

    const pathTraversal = renderEssentialEmail('security_alert', {
      accountWebUrl: 'https://account.classtime.kr',
      ctaPath: '//evil.example/phish',
    });
    expect(pathTraversal.html).toContain('https://account.classtime.kr/');
    expect(pathTraversal.html).not.toContain('evil.example');
  });

  it('rejects deferred billing templates and Supabase Auth-managed templates', () => {
    for (const code of DEFERRED_BILLING_TEMPLATE_CODES) {
      expect(() => renderEssentialEmail(code)).toThrow(/Deferred billing/);
    }
    for (const code of AUTH_MANAGED_TEMPLATE_CODES) {
      expect(() => renderEssentialEmail(code)).toThrow(/Supabase Auth/);
    }
    expect(() => renderEssentialEmail('nonexistent_template')).toThrow(/Unsupported/);
  });

  it('documents Supabase Auth templates using token_hash links', () => {
    expect(SUPABASE_AUTH_TEMPLATE_SPECS.map((s) => s.code)).toEqual([
      'signup_confirm',
      'password_reset',
      'email_change',
    ]);
    for (const spec of SUPABASE_AUTH_TEMPLATE_SPECS) {
      expect(spec.tokenHashPath).toContain('token_hash={{ .TokenHash }}');
      expect(spec.subjectKo).toContain('[ClassTime]');
    }
  });
});
