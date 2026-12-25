import { getDashboardURL } from "./router";
import { PageLink } from "./ui";

const CONTACT_EMAIL = import.meta.env.VITE_APP_ACCOUNTS_CONTACT_EMAIL;

export const PrivacyPage = () => (
  <main className="accounts-text-page">
    <PageLink href={getDashboardURL()}>Back</PageLink>
    <h1>Privacy notes</h1>

    <h2>What's stored when you sign in</h2>
    <ul>
      <li>
        Your name, email address and profile picture, as given by Google when
        you sign in.
      </li>
      <li>Your drawings with their images, and the names of your folders.</li>
      <li>When you created your account and last changed each drawing.</li>
      <li>The names of AI apps you connect, and when they were last used.</li>
    </ul>
    <p>
      It's stored with Google Firebase. The site itself is hosted by Vercel.
    </p>

    <h2>Who can see it</h2>
    <p>
      Other people using this site can't open your account's drawings. They
      aren't end-to-end encrypted though, so whoever runs this site could
      technically read them.
    </p>

    <h2>AI apps</h2>
    <p>
      If you connect an AI app like Claude, it can read all your drawings and
      folders, and change them. What it reads goes to the company behind the
      app, whose own privacy terms apply. You can disconnect it in the settings.
    </p>

    <h2>Deleting it</h2>
    <p>
      Deleting a drawing or folder is permanent. To remove everything, choose
      “Delete account” in the settings: it deletes your drawings, images,
      folders and account.
    </p>

    <h2>Other services</h2>
    <p>
      Live collaboration, shareable links, AI features and the library browser
      send what you use them for to servers run by the Excalidraw project.
    </p>

    {CONTACT_EMAIL && (
      <>
        <h2>Contact</h2>
        <p>
          Questions about your data:{" "}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
        </p>
      </>
    )}
  </main>
);
