import { openSelfHostedAuthDialog } from "../../cloud/selfHostedAuth";

// oxlint-disable-next-line t3code/no-hookless-use-function -- compatibility hook kept for callers opening the auth dialog
export function useT3ConnectAuthPrompt() {
  const openAuthPrompt = () => {
    openSelfHostedAuthDialog("devices");
  };
  return { openAuthPrompt };
}
