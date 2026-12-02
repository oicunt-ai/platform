export interface UsageAdmissionPort {
  checkHealth?(): Promise<boolean>;
  dailyStatus?(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly requestId: string;
    readonly correlationId: string;
  }): Promise<{
    readonly limit: number;
    readonly used: number;
    readonly remaining: number;
    readonly resetAt: string;
  }>;
  acquire(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly requestId: string;
    readonly correlationId: string;
    readonly stream: boolean;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly leaseId?: string | undefined }>;
  release(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly requestId: string;
    readonly correlationId: string;
    readonly leaseId: string;
  }): Promise<void>;
}
