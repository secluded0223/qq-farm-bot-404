export {};

/**
 * 支付渠道的类型定义。
 *
 * 设计目标：加一个支付渠道只写一个适配器文件，不在管理端写死任何字段。
 * 每个渠道自己声明需要哪些配置项（fields），管理端照着自动渲染表单，
 * 运维换个支付服务商只填配置，不用改代码——开源项目分发给别人时这点很关键。
 */

/** 管理端表单项。secret=true 的字段落盘加密、回显打码。 */
export interface PaymentFieldDef {
  key: string;
  label: string;
  type: 'text' | 'password' | 'url' | 'select';
  required?: boolean;
  placeholder?: string;
  hint?: string;
  secret?: boolean;
  options?: Array<{ label: string; value: string }>;
}

/** 单个渠道的落盘状态。config 里的 secret 字段是密文。 */
export interface PaymentChannelState {
  id: string;
  enabled: boolean;
  config: Record<string, string>;
  updatedAt: number;
}

export interface PaymentChannelsData {
  channels: Record<string, PaymentChannelState>;
}

/** 下单入参。渠道适配器只用这些，不接触业务数据。 */
export interface CreatePaymentInput {
  /** 商户订单号，全局唯一，回调靠它找订单。 */
  tradeNo: string;
  /** 商品名，支付页上显示给用户看。 */
  subject: string;
  /** 金额，单位「分」。 */
  amount: number;
  /** 异步回调地址（服务端对服务端）。 */
  notifyUrl: string;
  /** 同步跳转地址（用户浏览器）。 */
  returnUrl: string;
}

export interface CreatePaymentResult {
  /** 用户需要打开的收银台地址。 */
  payUrl: string;
}

/** 验签通过后的回调结果。 */
export interface PaymentCallbackResult {
  ok: boolean;
  /** 验签失败时的原因，只写日志，不回给外部。 */
  error?: string;
  /** 商户订单号。 */
  tradeNo?: string;
  /** 支付平台自己的流水号，用于对账与防重复入账。 */
  gatewayTradeNo?: string;
  /** 实付金额（分）。与订单金额不一致时拒绝入账。 */
  amount?: number;
  paid?: boolean;
  /** 原始回调参数，落库备查。 */
  raw?: Record<string, any>;
}

export interface PaymentChannelDefinition {
  id: string;
  label: string;
  description: string;
  fields: PaymentFieldDef[];
  /** 用已解密（明文）的配置发起支付。 */
  createPayment: (config: Record<string, string>, input: CreatePaymentInput) => Promise<CreatePaymentResult>;
  /** 校验回调并解析出订单号与金额。 */
  verifyCallback: (config: Record<string, string>, params: Record<string, any>) => PaymentCallbackResult;
  /** 回调成功时必须原样返回给支付平台的响应体（易支付要求纯文本 success）。 */
  callbackAck: () => string;
}
