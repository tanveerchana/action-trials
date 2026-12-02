export interface Location {
  file: string;
  line: number;
  column: number;
}

export interface DiscoveredTool extends Location {
  name: string;
  execute: 'resolved' | 'unresolved' | 'absent';
}

export interface Finding extends Location {
  rule: 'returned-tool-error';
  tool: string;
  verification: 'sdk-reproduced' | 'source-only';
  sdkVersion?: string;
  message: string;
  next: string;
}

export interface InspectionReport {
  kind: 'inspection';
  schemaVersion: 1;
  files: number;
  tools: DiscoveredTool[];
  requests: Array<Location & { api: string }>;
  findings: Finding[];
  gaps: Array<Location & { reason: string }>;
  errors: Array<{ file: string; message: string }>;
  summary: { reproduced: number; sourceOnly: number; gaps: number; errors: number };
}
