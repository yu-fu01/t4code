import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { isPlainHttpNonLocalUrl, parseRelayServerUrlInput } from "@t3tools/shared/relayUrl";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SheetHeader } from "../../components/ui/SheetHeader";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSelfHostedAuth } from "./selfHostedAuth";
import { T3ConnectProfilePage } from "./T3ConnectProfilePage";
import { ConnectionFormField } from "../connection/ConnectionFormField";

export function AccountView({
  onClose,
  headerPresentation = "inline",
}: {
  readonly onClose: () => void;
  readonly headerPresentation?: "native" | "inline";
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const auth = useSelfHostedAuth();

  const [serverUrl, setServerUrl] = useState(auth.lastServerUrl);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"signin" | "register">("signin");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newAccountUsername, setNewAccountUsername] = useState("");
  const [newAccountPassword, setNewAccountPassword] = useState("");
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [adminMessage, setAdminMessage] = useState<string | null>(null);

  const normalizedPreview = parseRelayServerUrlInput(serverUrl);
  const showInsecureHint = normalizedPreview !== null && isPlainHttpNonLocalUrl(normalizedPreview);

  const handleSignInSubmit = async () => {
    setError(null);
    setSubmitting(true);
    const deviceLabel = Platform.OS === "ios" ? "iOS" : "Android";
    const result = await settlePromise(() =>
      mode === "register"
        ? auth.register({ serverUrl, username, password, deviceLabel })
        : auth.signIn({ serverUrl, username, password, deviceLabel }),
    );
    setSubmitting(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not sign in to the relay server.`,
      );
      return;
    }
    setPassword("");
    onClose();
  };

  const handleCreateUser = async () => {
    setAdminMessage(null);
    setCreatingAccount(true);
    const result = await settlePromise(() =>
      auth.createUser({
        username: newAccountUsername,
        password: newAccountPassword,
        role: "user",
      }),
    );
    setCreatingAccount(false);
    if (result._tag === "Failure") {
      setAdminMessage(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not create user account.`,
      );
      return;
    }
    setNewAccountUsername("");
    setNewAccountPassword("");
    setAdminMessage(gt`Created account ${{ username: result.value.username }}.`);
  };

  const handleSignOut = async () => {
    await auth.signOut();
    onClose();
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader presentation={headerPresentation} title={gt`T4 Connect`} onClose={onClose} />
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: Math.max(insets.bottom, 24) + 24,
          gap: 20,
        }}
      >
        {auth.isSignedIn && auth.user ? (
          <>
            <View collapsable={false} className="gap-1.5 rounded-[16px] bg-surface p-4">
              <AppText className="text-base font-t3-semibold text-foreground">
                <T>
                  Signed in as <Var>{auth.user.username}</Var>
                </T>
              </AppText>
              <AppText className="text-xs text-foreground-muted">{auth.serverUrl ?? ""}</AppText>
              <View collapsable={false} className="mt-3">
                <Button
                  label={gt`Sign out`}
                  tone="secondary"
                  onPress={() => void handleSignOut()}
                />
              </View>
            </View>

            <View collapsable={false} className="min-h-[240px]">
              <T3ConnectProfilePage />
            </View>

            {auth.user.role === "admin" ? (
              <View collapsable={false} className="gap-3 rounded-[16px] bg-surface p-4">
                <AppText className="text-sm font-t3-semibold text-foreground">
                  <T>Add user account</T>
                </AppText>
                <ConnectionFormField
                  label={gt`Username`}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={newAccountUsername}
                  onChangeText={setNewAccountUsername}
                  placeholder={gt`Username`}
                />
                <ConnectionFormField
                  label={gt`Password`}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={newAccountPassword}
                  onChangeText={setNewAccountPassword}
                  placeholder={gt`Minimum 6 characters`}
                />
                {adminMessage ? (
                  <AppText className="text-xs text-foreground-muted">{adminMessage}</AppText>
                ) : null}
                <Button
                  label={creatingAccount ? gt`Creating...` : gt`Create user`}
                  disabled={
                    creatingAccount ||
                    newAccountUsername.trim().length < 2 ||
                    newAccountPassword.length < 6
                  }
                  onPress={() => void handleCreateUser()}
                />
              </View>
            ) : null}
          </>
        ) : (
          <View collapsable={false} className="gap-4">
            <AppText className="text-sm text-foreground-muted">
              <T>
                Enter your T4 Connect server IP or domain and sign in to automatically discover your
                devices under the same account.
              </T>
            </AppText>

            <ConnectionFormField
              label={gt`Server address`}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="https://relay.example.com or 203.0.113.10:8787"
              value={serverUrl}
              onChangeText={setServerUrl}
            />

            {showInsecureHint ? (
              <AppText className="text-xs text-warning">
                <T>
                  Plain HTTP over a public IP sends credentials unencrypted. Prefer HTTPS with a
                  domain or reverse proxy in production.
                </T>
              </AppText>
            ) : null}

            <ConnectionFormField
              label={gt`Username`}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={gt`Enter your username`}
              value={username}
              onChangeText={setUsername}
            />

            <ConnectionFormField
              label={gt`Password`}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={gt`Enter your password`}
              value={password}
              onChangeText={setPassword}
            />

            {error ? <AppText className="text-xs text-destructive">{error}</AppText> : null}

            <Button
              label={
                submitting
                  ? gt`Connecting...`
                  : mode === "register"
                    ? gt`Create account`
                    : gt`Sign in`
              }
              disabled={submitting || !serverUrl.trim() || !username.trim() || !password}
              onPress={() => void handleSignInSubmit()}
            />

            <Button
              label={mode === "signin" ? gt`Register new account` : gt`Back to sign in`}
              tone="text"
              onPress={() => {
                setError(null);
                setMode(mode === "signin" ? "register" : "signin");
              }}
            />
          </View>
        )}
      </ScrollView>
    </View>
  );
}
