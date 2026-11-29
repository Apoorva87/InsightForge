export function startIntegrationApi(port: number): Promise<{
  revokeSam(): Promise<void>;
  close(): Promise<void>;
}>;
