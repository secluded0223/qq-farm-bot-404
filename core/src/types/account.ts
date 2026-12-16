export {};
export interface Account {
  id: string;
  /** 所属租户。历史数据由 scripts/migrate-tenant.cjs 回填，缺省视为未归属。 */
  tenantId?: string;
  name: string;
  code: string;
  platform: string;
  uin: string;
  qq: string;
  avatar: string;
  nick?: string;
  /** 微信侧稳定身份（扫码 openid）；用于新增账号判重，避免同名备注互相覆盖。 */
  openid?: string;
  /** 游戏侧 gid；登录成功后可回填，优先作为账号身份键。 */
  gid?: string;
  /** 是否在服务重启后自动恢复运行；旧账号缺省视为 false。 */
  autoStart?: boolean;
  /** 微信账号的 openid，扫码时由登录服务返回，续期要用它做标识。 */
  wxid?: string;
  /** 微信滚动刷新凭证：续期成功后旧值立即失效，必须随新值一起落盘。 */
  refreshtoken?: string;
  accesstoken?: string;
  /** 长效登录凭证，未过期时可直接换游戏 Code，不必消耗滚动的 refreshtoken。 */
  loginBuffer?: string;
  expires_in?: number;
  expires_at?: number;
  wxCredentialRefreshedAt?: number;
  wxCredentialLastAttemptAt?: number;
  wxCredentialRefreshError?: string;
  /** 凭据密文解密失败（换了机器或密钥丢失），需要重新扫码。 */
  credentialDecryptError?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AccountsData {
  accounts: Account[];
  nextId: number;
}
