// oxlint-disable-next-line t3code/no-hookless-use-function -- compatibility stub kept for legacy Clerk load-failure callers
export function useClerkLoadFailed(): boolean {
  return false;
}

export function retryClerkLoad(): void {
  // No-op: self-hosted authentication does not depend on external Clerk scripts.
}
