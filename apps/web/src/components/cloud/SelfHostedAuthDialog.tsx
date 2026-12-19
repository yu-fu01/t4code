import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { SelfHostedRelayRole, SelfHostedRelayUser } from "@t3tools/contracts/relay";
import { isPlainHttpNonLocalUrl, parseRelayServerUrlInput } from "@t3tools/shared/relayUrl";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  KeyRoundIcon,
  LogOutIcon,
  PlusIcon,
  ServerIcon,
  ShieldIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import {
  closeSelfHostedAuthDialog,
  type SelfHostedAuthDialogTab,
  selfHostedSessionManager,
  setSelfHostedAuthDialogTab,
  useSelfHostedAuth,
  useSelfHostedAuthDialogState,
} from "../../cloud/selfHostedAuth";
import { T3ConnectUserProfilePage } from "../clerk/T3ConnectUserProfilePage";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Separator } from "../ui/separator";

function SignInForm() {
  const gt = useGT();
  const m = useMessages();
  const auth = useSelfHostedAuth();
  const [serverUrl, setServerUrl] = useState(auth.lastServerUrl);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"signin" | "register">("signin");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const normalizedPreview = parseRelayServerUrlInput(serverUrl);
  const showInsecureHint = normalizedPreview !== null && isPlainHttpNonLocalUrl(normalizedPreview);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    const deviceLabel =
      typeof navigator !== "undefined" && navigator.platform ? navigator.platform : gt`Web`;
    const result = await settlePromise(() =>
      mode === "register"
        ? auth.register({
            serverUrl,
            username,
            password,
            deviceLabel,
          })
        : auth.signIn({
            serverUrl,
            username,
            password,
            deviceLabel,
          }),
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
    closeSelfHostedAuthDialog();
  };

  const formId = "t4-relay-signin-form";

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {mode === "register" ? <T>Create T4 Connect account</T> : <T>Sign in to T4 Connect</T>}
        </DialogTitle>
        <DialogDescription>
          <T>
            Connect to your T4 Connect server using its public IP or domain to automatically
            discover and control your devices under the same account.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <form id={formId} onSubmit={(event) => void handleSubmit(event)} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="t4-relay-server-url">
              <T>Server address (domain or public IP)</T>
            </Label>
            <Input
              id="t4-relay-server-url"
              type="text"
              autoComplete="url"
              placeholder="https://relay.example.com or 203.0.113.10:8787"
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
              required
            />
          </div>

          {showInsecureHint ? (
            <Alert variant="warning">
              <AlertTriangleIcon />
              <AlertTitle>
                <T>Unencrypted HTTP connection</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  Using plain HTTP over a public IP sends credentials without TLS. Prefer HTTPS with
                  a domain or reverse proxy in production.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="t4-relay-username">
              <T>Username</T>
            </Label>
            <Input
              id="t4-relay-username"
              type="text"
              autoComplete="username"
              placeholder={gt`Enter your username`}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="t4-relay-password">
              <T>Password</T>
            </Label>
            <Input
              id="t4-relay-password"
              type="password"
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              placeholder={gt`Enter your password`}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </div>

          {error ? (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </form>
      </DialogPanel>

      <DialogFooter className="flex-row items-center justify-between">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setError(null);
            setMode(mode === "signin" ? "register" : "signin");
          }}
        >
          {mode === "signin" ? <T>Register new account</T> : <T>Back to sign in</T>}
        </Button>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" onClick={closeSelfHostedAuthDialog}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={submitting}>
            {submitting ? (
              <T>Connecting...</T>
            ) : mode === "register" ? (
              <T>Create account</T>
            ) : (
              <T>Sign in</T>
            )}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

function SecurityTab() {
  const gt = useGT();
  const m = useMessages();
  const auth = useSelfHostedAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSaved(false);
    setSubmitting(true);
    const result = await settlePromise(() => auth.changePassword({ currentPassword, newPassword }));
    setSubmitting(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not update password.`,
      );
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setSaved(true);
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="t4-current-password">
          <T>Current password</T>
        </Label>
        <Input
          id="t4-current-password"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="t4-new-password">
          <T>New password</T>
        </Label>
        <Input
          id="t4-new-password"
          type="password"
          autoComplete="new-password"
          minLength={6}
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          required
        />
      </div>
      {error ? (
        <Alert variant="error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {saved ? (
        <Alert variant="success">
          <AlertDescription>
            <T>Password updated. Other sessions on this account have been signed out.</T>
          </AlertDescription>
        </Alert>
      ) : null}
      <Button type="submit" disabled={submitting}>
        {submitting ? <T>Updating...</T> : <T>Update password</T>}
      </Button>
    </form>
  );
}

function AdminUsersTab() {
  const gt = useGT();
  const m = useMessages();
  const auth = useSelfHostedAuth();
  const [users, setUsers] = useState<ReadonlyArray<SelfHostedRelayUser>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<SelfHostedRelayRole>("user");
  const [creating, setCreating] = useState(false);

  const reloadUsers = async () => {
    setLoading(true);
    setError(null);
    const result = await settlePromise(() => selfHostedSessionManager.listUsers());
    setLoading(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not load server accounts.`,
      );
      return;
    }
    setUsers(result.value);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the admin user list from the remote relay server when opening the tab
  useEffect(() => {
    if (!auth.accountKey) return;
    let cancelled = false;
    void settlePromise(() => selfHostedSessionManager.listUsers()).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result._tag === "Failure") {
        setError(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ??
            gt`Could not load server accounts.`,
        );
        return;
      }
      setError(null);
      setUsers(result.value);
    });
    return () => {
      cancelled = true;
    };
  }, [auth.accountKey, gt, m]);

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    const result = await settlePromise(() =>
      auth.createUser({ username: newUsername, password: newPassword, role: newRole }),
    );
    setCreating(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not create account.`,
      );
      return;
    }
    setNewUsername("");
    setNewPassword("");
    setNewRole("user");
    await reloadUsers();
  };

  const handleDelete = async (userId: string) => {
    setError(null);
    const result = await settlePromise(() => auth.deleteUser(userId));
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Could not delete account.`,
      );
      return;
    }
    await reloadUsers();
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={(event) => void handleCreate(event)}
        className="space-y-3 rounded-lg border p-3"
      >
        <div className="text-sm font-medium">
          <T>Add user account</T>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Input
            type="text"
            placeholder={gt`Username`}
            value={newUsername}
            onChange={(event) => setNewUsername(event.target.value)}
            required
          />
          <Input
            type="password"
            placeholder={gt`Password (min 6 chars)`}
            minLength={6}
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            required
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant={newRole === "user" ? "secondary" : "ghost"}
              onClick={() => setNewRole("user")}
            >
              <T>User</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={newRole === "admin" ? "secondary" : "ghost"}
              onClick={() => setNewRole("admin")}
            >
              <T>Admin</T>
            </Button>
          </div>
          <Button type="submit" size="sm" disabled={creating}>
            <PlusIcon />
            {creating ? <T>Creating...</T> : <T>Create user</T>}
          </Button>
        </div>
      </form>

      {error ? (
        <Alert variant="error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2">
        {loading ? (
          <p className="text-muted-foreground text-sm">
            <T>Loading accounts...</T>
          </p>
        ) : (
          users.map((item) => (
            <div
              key={item.id}
              className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">{item.username}</span>
                  <Badge variant={item.role === "admin" ? "secondary" : "outline"}>
                    {item.role === "admin" ? <T>Admin</T> : <T>User</T>}
                  </Badge>
                </div>
              </div>
              {item.id !== auth.userId ? (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Delete account ${{ username: item.username }}`}
                  onClick={() => void handleDelete(item.id)}
                >
                  <Trash2Icon />
                </Button>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function AccountView({ activeTab }: { readonly activeTab: SelfHostedAuthDialogTab }) {
  const auth = useSelfHostedAuth();
  const isAdmin = auth.user?.role === "admin";
  const effectiveTab: SelfHostedAuthDialogTab =
    activeTab === "users" && !isAdmin ? "devices" : activeTab;

  const handleSignOut = async () => {
    await auth.signOut();
    closeSelfHostedAuthDialog();
  };

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-2">
          <DialogTitle>
            <T>
              Signed in as <Var>{auth.user?.username ?? ""}</Var>
            </T>
          </DialogTitle>
          {isAdmin ? (
            <Badge variant="secondary">
              <ShieldIcon />
              <T>Admin</T>
            </Badge>
          ) : null}
        </div>
        <DialogDescription>
          <span className="break-all font-mono text-xs">{auth.serverUrl ?? ""}</span>
        </DialogDescription>
        <div className="flex flex-wrap items-center gap-1.5 pt-2">
          <Button
            type="button"
            size="sm"
            variant={effectiveTab === "devices" ? "secondary" : "ghost"}
            onClick={() => setSelfHostedAuthDialogTab("devices")}
          >
            <ServerIcon />
            <T>Devices</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={effectiveTab === "security" ? "secondary" : "ghost"}
            onClick={() => setSelfHostedAuthDialogTab("security")}
          >
            <KeyRoundIcon />
            <T>Password</T>
          </Button>
          {isAdmin ? (
            <Button
              type="button"
              size="sm"
              variant={effectiveTab === "users" ? "secondary" : "ghost"}
              onClick={() => setSelfHostedAuthDialogTab("users")}
            >
              <UsersIcon />
              <T>Accounts</T>
            </Button>
          ) : null}
        </div>
      </DialogHeader>

      <Separator />

      <DialogPanel>
        {effectiveTab === "devices" ? <T3ConnectUserProfilePage /> : null}
        {effectiveTab === "security" ? <SecurityTab /> : null}
        {effectiveTab === "users" && isAdmin ? <AdminUsersTab /> : null}
      </DialogPanel>

      <DialogFooter className="flex-row items-center justify-between">
        <Button type="button" variant="outline" onClick={() => void handleSignOut()}>
          <LogOutIcon />
          <T>Sign out</T>
        </Button>
        <Button type="button" variant="secondary" onClick={closeSelfHostedAuthDialog}>
          <T>Done</T>
        </Button>
      </DialogFooter>
    </>
  );
}

export function SelfHostedAuthDialog() {
  const state = useSelfHostedAuthDialogState();
  const auth = useSelfHostedAuth();

  return (
    <Dialog
      open={state.open}
      onOpenChange={(open) => {
        if (!open) closeSelfHostedAuthDialog();
      }}
    >
      <DialogPopup className="max-w-lg">
        {auth.isSignedIn ? <AccountView activeTab={state.tab} /> : <SignInForm />}
      </DialogPopup>
    </Dialog>
  );
}
