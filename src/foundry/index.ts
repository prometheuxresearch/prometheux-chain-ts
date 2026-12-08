export { actionEdits, type ObjectEdit, type ObjectLocator } from "./edits.ts";
export { metadataFromMaker } from "./maker.ts";
export type * from "./metadata.ts";
export {
  checkBinds,
  checkOsdkBinds,
  type OsdkBind,
  type OsdkBindIssue,
  type OsdkBindIssueCode,
  type OsdkBindScaffold,
  osdkBindFor,
  osdkBindsFor,
  osdkBindsFromAnalysis,
  readOsdkBinds,
  type ScaffoldedBind,
} from "./osdk.ts";
export { metadataFromOsdkOutput } from "./osdk-output.ts";
export {
  type ProgramIssue,
  type ProgramSync,
  type SyncResult,
  syncPrograms,
  type VadalogModule,
  vadalogModules,
} from "./repository.ts";
export {
  applyRewrites,
  diffOntology,
  impactOn,
  impactOnBinds,
  type LockedParameter,
  lockBinds,
  lockOntology,
  type OntologyChange,
  type OntologyDiff,
  type OntologyLock,
  type ProgramImpact,
  type SchemaRewrite,
  type SyncIssue,
  type SyncIssueCode,
} from "./sync.ts";
export {
  compareRows,
  type MockObjects,
  type ObjectTypeRef,
  type OsdkClientLike,
  type OsdkRead,
  osdkReads,
  readThrough,
  runVadalogTest,
  type VadalogTestOptions,
  type VadalogTestRun,
  withMockObjects,
} from "./testing.ts";
export {
  createFoundryVadalog,
  type ExecuteQueryOptions,
  executeQueryCall,
  type FoundryAnalyzeResult,
  type FoundryBind,
  type FoundryEvaluateOptions,
  type FoundryVadalog,
  type FoundryVadalogOptions,
  type FoundryValidateResult,
  type FunctionCall,
  type FunctionNames,
  functionNames,
  type OsdkQueryClient,
  osdkCall,
  records,
  VadalogError,
  type VadalogResult,
} from "./vadalog.ts";
