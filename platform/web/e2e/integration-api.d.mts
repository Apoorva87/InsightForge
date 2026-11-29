export function startIntegrationApi(port: number): Promise<{
  seedReportingCohort(): Promise<{ groupId: string; finish(): Promise<void> }>;
  revokeSam(): Promise<void>;
  close(): Promise<void>;
}>;
