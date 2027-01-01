import type { Metadata } from "next";

export const metadata: Metadata = { title: "Règles de confidentialité" };

const CONTACT = "contact@bebertai.fr";

const H2 = "pt-2 text-base font-semibold";

// Public: linked from Google's consent screen for the Drive access.
export default function PrivacyPage() {
  return (
    <article className="w-full max-w-2xl space-y-4 rounded-xl border bg-background p-6 text-sm leading-6 md:p-8">
      <h1 className="text-2xl font-bold">Règles de confidentialité</h1>
      <p className="text-muted-foreground">Bebert AI, https://bebertai.fr. Dernière mise à jour : 1er janvier 2027.</p>

      <h2 className={H2}>Données conservées</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>Votre compte : nom, adresse e-mail, mot de passe chiffré.</li>
        <li>
          Les documents que vous importez depuis votre ordinateur ou ajoutez à une conversation, et pour tous vos documents
          (Google Drive compris) : leur nom, leur emplacement, le texte extrait, la description des images et leur indexation.
        </li>
        <li>Vos projets et vos conversations avec l&apos;assistant.</li>
        <li>Si vous connectez Google Drive : le jeton d&apos;accès, chiffré.</li>
      </ul>
      <p>Ces données sont rattachées à votre compte : les autres utilisateurs n&apos;y ont pas accès.</p>

      <h2 className={H2}>Google Drive</h2>
      <p>
        Avec votre accord, Bebert AI accède à votre Google Drive en lecture seule, uniquement pour les dossiers et fichiers que vous
        choisissez, et les garde à jour si vous le demandez. Il ne crée, ne modifie, ne déplace, ne supprime et ne partage jamais
        vos fichiers Drive. Un fichier est téléchargé pour en extraire le texte ; une copie peut être gardée temporairement pour
        afficher ses pages, puis elle est effacée. Le jeton d&apos;accès est supprimé lorsque vous déconnectez Google Drive.
      </p>
      <p>
        L&apos;utilisation et le transfert vers toute autre application des informations reçues des API Google respectent les{" "}
        <a className="underline" href="https://developers.google.com/terms/api-services-user-data-policy">
          règles relatives aux données utilisateur des services API Google
        </a>
        , y compris les exigences d&apos;utilisation limitée.
      </p>

      <h2 className={H2}>Utilisation</h2>
      <p>
        Vos données servent uniquement à vous permettre de rechercher dans vos documents et de leur poser des questions. Bebert AI
        ne les vend pas, ne les loue pas, ne s&apos;en sert pas pour de la publicité ou du profilage, et ne les utilise pas pour
        entraîner ses propres modèles d&apos;IA. Elles ne sont transmises à personne d&apos;autre que les fournisseurs
        d&apos;IA ci-dessous, et seulement pour faire fonctionner le service.
      </p>

      <h2 className={H2}>Fournisseurs d&apos;IA</h2>
      <p>
        Pour lire les documents et rédiger les réponses, Bebert AI utilise des modèles d&apos;IA auto-hébergés ou ceux de deux
        fournisseurs externes, Anthropic et DeepInfra. Le fournisseur reçoit alors le contenu nécessaire : les pages à lire lors de
        l&apos;indexation, puis votre question et les passages pertinents de vos documents à chaque réponse.
      </p>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          Leurs conditions commerciales leur interdisent d&apos;entraîner leurs modèles sur le contenu que Bebert AI leur envoie.
        </li>
        <li>
          <a className="underline" href="https://deepinfra.com/privacy">DeepInfra</a> ne conserve pas ce contenu au-delà du temps
          nécessaire pour traiter la requête.
        </li>
        <li>
          <a className="underline" href="https://privacy.claude.com">Anthropic</a> le supprime sous 30 jours, sauf s&apos;il doit
          le garder plus longtemps pour faire respecter ses règles d&apos;usage ou pour se conformer à la loi.
        </li>
        <li>
          Ces traitements peuvent avoir lieu hors de l&apos;Union européenne, notamment aux États-Unis, dans le cadre des
          engagements contractuels de protection des données de ces fournisseurs.
        </li>
      </ul>

      <h2 className={H2}>Hébergement</h2>
      <p>Le service et vos données sont hébergés dans l&apos;Union européenne, chez OVHcloud.</p>

      <h2 className={H2}>Vos droits</h2>
      <p>
        Vous pouvez supprimer vos documents, sources et conversations depuis l&apos;application à tout moment, et votre compte
        depuis la page « Mon compte » : vos documents, sources, projets, conversations et votre accès à Google Drive sont alors
        effacés de Bebert AI. Le contenu déjà transmis à un fournisseur d&apos;IA suit ses propres durées de conservation,
        indiquées plus haut. Pour accéder à vos données, les rectifier ou pour toute question, écrivez à{" "}
        <a className="underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>. Vous pouvez aussi adresser une réclamation à la CNIL.
      </p>
    </article>
  );
}
