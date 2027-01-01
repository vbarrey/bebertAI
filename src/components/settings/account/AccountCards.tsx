"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { Monitor, Moon, Sun } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TruncatedText } from "@/components/ui/truncated-text";
import { authClient, authErrorMessage } from "@/lib/auth-client";
import { cn } from "@/lib/utils";

export function ProfileCard({ name, email }: { name: string; email: string }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const newName = String(new FormData(event.currentTarget).get("name")).trim();

    if (!newName) {
      setError("Le nom ne peut pas être vide.");
      return;
    }

    setPending(true);
    const { error } = await authClient.updateUser({ name: newName });
    setPending(false);

    if (error) {
      setError(authErrorMessage(error));
      return;
    }

    setError(undefined);
    toast.success("Votre nom a été enregistré.");
    // The sidebar shows the name read from the session on the server.
    router.refresh();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Profil</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={save}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="name">Nom</FieldLabel>
              <Input id="name" name="name" defaultValue={name} autoComplete="name" required maxLength={100} />
            </Field>
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" value={email} readOnly />
            </Field>
            {error && <FieldError>{error}</FieldError>}
            <Button type="submit" disabled={pending} className="self-start">
              {pending ? "Enregistrement…" : "Enregistrer"}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

export function PasswordCard({ email }: { email: string }) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  async function change(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const newPassword = String(form.get("newPassword"));

    if (newPassword !== form.get("confirmation")) {
      setError("Les mots de passe ne correspondent pas.");
      return;
    }

    setPending(true);
    const { error } = await authClient.changePassword({
      currentPassword: String(form.get("currentPassword")),
      newPassword,
      revokeOtherSessions: true,
    });
    setPending(false);

    if (error) {
      setError(authErrorMessage(error));
      return;
    }

    setError(undefined);
    formElement.reset();
    toast.success("Votre mot de passe a été changé et vos autres sessions ont été fermées.");
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Mot de passe</CardTitle>
        <CardDescription>Vos sessions ouvertes sur d&apos;autres appareils seront fermées.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={change}>
          {/* For the password managers: the account the new password belongs to. */}
          <input type="email" autoComplete="username" value={email} readOnly hidden />
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="currentPassword">Mot de passe actuel</FieldLabel>
              <Input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required />
            </Field>
            <Field>
              <FieldLabel htmlFor="newPassword">Nouveau mot de passe</FieldLabel>
              <Input id="newPassword" name="newPassword" type="password" autoComplete="new-password" required minLength={8} maxLength={128} />
            </Field>
            <Field>
              <FieldLabel htmlFor="confirmation">Confirmation</FieldLabel>
              <Input id="confirmation" name="confirmation" type="password" autoComplete="new-password" required />
            </Field>
            {error && <FieldError>{error}</FieldError>}
            <Button type="submit" disabled={pending} className="self-start">
              {pending ? "Enregistrement…" : "Changer le mot de passe"}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

export function DeleteAccountCard({ email }: { email: string }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  async function remove(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    const { error } = await authClient.deleteUser({ password: String(new FormData(event.currentTarget).get("password")) });

    if (error) {
      setPending(false);
      setError(authErrorMessage(error));
      return;
    }

    router.replace("/login");
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Supprimer mon compte</CardTitle>
        <CardDescription>
          Efface définitivement votre compte et toutes ses données : documents, sources, projets, conversations et
          accès à Google Drive. Vos fichiers dans Google Drive ne sont pas touchés.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <AlertDialog onOpenChange={() => setError(undefined)}>
          <AlertDialogTrigger asChild>
            <Button variant="destructive">Supprimer mon compte</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <form onSubmit={remove} className="flex flex-col gap-4">
              <AlertDialogHeader>
                <AlertDialogTitle>Supprimer définitivement votre compte ?</AlertDialogTitle>
                <AlertDialogDescription>
                  Tous vos documents, sources, projets et conversations seront effacés. Cette action est irréversible.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <input type="email" autoComplete="username" value={email} readOnly hidden />
              <Field>
                <FieldLabel htmlFor="deletePassword">Mot de passe</FieldLabel>
                <Input id="deletePassword" name="password" type="password" autoComplete="current-password" required />
              </Field>
              {error && <FieldError>{error}</FieldError>}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={pending}>Annuler</AlertDialogCancel>
                <Button type="submit" variant="destructive" disabled={pending}>
                  {pending ? "Suppression…" : "Supprimer définitivement"}
                </Button>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}

const THEMES = [
  { value: "light", label: "Clair", Icon: Sun },
  { value: "dark", label: "Sombre", Icon: Moon },
  { value: "system", label: "Système", Icon: Monitor },
] as const;

const noSubscription = () => () => {};

export function AppearanceCard() {
  const { theme, setTheme } = useTheme();
  // The theme is only known in the browser: nothing is selected before hydration.
  const hydrated = useSyncExternalStore(noSubscription, () => true, () => false);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Apparence</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-2">
          {THEMES.map(({ value, label, Icon }) => {
            const selected = hydrated && theme === value;

            return (
              <Button
                key={value}
                type="button"
                aria-pressed={selected}
                variant="outline"
                onClick={() => setTheme(value)}
                className={cn(selected && "border-primary bg-accent")}
              >
                <Icon />
                {label}
              </Button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

type DriveConnection = { connected: false } | { connected: true; email: string };

export function GoogleDriveCard() {
  const [connection, setConnection] = useState<DriveConnection>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    fetch("/api/google-drive")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setConnection(await response.json());
      })
      .catch(() => setError("Impossible de lire la connexion Google Drive."));
  }, []);

  async function disconnect() {
    const response = await fetch("/api/google-drive", { method: "DELETE" }).catch(() => null);

    if (!response?.ok) {
      setError("Impossible de déconnecter Google Drive.");
      return;
    }

    setError(undefined);
    setConnection({ connected: false });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Google Drive</CardTitle>
        <CardDescription>Importez vos documents depuis votre Google Drive.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error && <FieldError>{error}</FieldError>}

        {connection?.connected ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <p className="min-w-0 flex-1 text-sm">
              Connecté avec <TruncatedText className="font-medium">{connection.email}</TruncatedText>
            </p>

            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline">Déconnecter</Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Déconnecter Google Drive ?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Les documents déjà importés restent disponibles. Vous pourrez reconnecter votre compte à tout moment.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Annuler</AlertDialogCancel>
                  <AlertDialogAction onClick={disconnect}>Déconnecter</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        ) : connection ? (
          <Button asChild className="self-start">
            <a href="/api/google-drive/auth">Connecter Google Drive</a>
          </Button>
        ) : (
          !error && <p className="text-sm text-muted-foreground">Chargement…</p>
        )}
      </CardContent>
    </Card>
  );
}
