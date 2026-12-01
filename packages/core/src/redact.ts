export interface RedactResult {
  content: string;
  redactionCount: number;
  findings: string[];
}

interface SecretRule {
  name: string;
  pattern: RegExp;
  replace: (match: string, ...groups: string[]) => string;
}

const PLACEHOLDER_RE = /^(?:\[REDACTED:|your[_-]?|example|dummy|test|placeholder|xxx+|changeme|<[^>]+>|\$\{[^}]+\})/i;

const SECRET_RULES: SecretRule[] = [
  {
    name: 'Private Key Block',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED:PRIVATE_KEY]',
  },
  {
    name: 'OpenAI Key',
    pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: () => '[REDACTED:OPENAI_KEY]',
  },
  {
    name: 'Anthropic Key',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    replace: () => '[REDACTED:ANTHROPIC_KEY]',
  },
  {
    name: 'GitHub Token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replace: () => '[REDACTED:GITHUB_TOKEN]',
  },
  {
    name: 'AWS Access Key',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: () => '[REDACTED:AWS_ACCESS_KEY]',
  },
  {
    name: 'Slack Token',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replace: () => '[REDACTED:SLACK_TOKEN]',
  },
  {
    name: 'Database Connection Password',
    pattern: /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:)([^@\s]+)@/gi,
    replace: (_m, prefix: string, secret: string) =>
      PLACEHOLDER_RE.test(secret) ? _m : `${prefix}[REDACTED:DB_PASSWORD]@`,
  },
  {
    name: 'Env Assignment Secret',
    pattern: /^([ \t]*(?:export\s+)?[A-Z0-9_]*(?:API_KEY|SECRET_KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|PASSWORD|CLIENT_SECRET)[A-Z0-9_]*[ \t]*=[ \t]*["']?)([^\s"'#\r\n]{8,})(["']?)/gm,
    replace: (m, prefix: string, val: string, suffix: string) =>
      PLACEHOLDER_RE.test(val) ? m : `${prefix}[REDACTED:ENV_SECRET]${suffix}`,
  },
];

export function redactSecrets(content: string): RedactResult {
  let updated = content;
  let redactionCount = 0;
  const findings = new Set<string>();

  for (const rule of SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    updated = updated.replace(rule.pattern, (...args) => {
      const fullMatch = args[0] as string;
      const replacement = rule.replace(fullMatch, ...(args.slice(1, -2) as string[]));
      if (replacement !== fullMatch) {
        redactionCount++;
        findings.add(rule.name);
      }
      return replacement;
    });
  }

  return {
    content: updated,
    redactionCount,
    findings: Array.from(findings),
  };
}
