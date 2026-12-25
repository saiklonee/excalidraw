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
      <li>
        Your drawings with their images, the names of your folders, and your
        shape library.
      </li>
      <li>When you created your account and last changed each drawing.</li>
      <li>
        Comments, with the name of who wrote them and when, and when you last
        looked at a drawing's comments.
      </li>
      <li>
        The teams you're in, with your name, email address, role and when you
        joined.
      </li>
      <li>The names of AI apps you connect, and when they were last used.</li>
    </ul>
    <p>
      It's stored with Google Firebase. The site itself is hosted by Vercel.
    </p>

    <h2>Who can see it</h2>
    <p>
      Other people using this site can't open your account's drawings, unless
      you share them. They aren't end-to-end encrypted though, so whoever runs
      this site could technically read them.
    </p>

    <h2>Shared drawings</h2>
    <p>
      Anyone who has the link of a drawing you share can open it, with its name
      and images, and change it if you allow that. They don't need an account.
      They don't see your other drawings. You can turn sharing off at any time,
      but not take back what they've already seen or copied.
    </p>
    <p>
      While a shared drawing is open, others who have it open see your display
      name, or the name you typed, and your pointer. Changes go through a
      Firebase database in Singapore, and are removed from it once they're saved
      with the drawing.
    </p>
    <p>
      If you allow comments, those who have the link see all comments on the
      drawing, with the names of who wrote them. To comment without an account,
      your browser is given an anonymous one, which holds nothing about you
      besides a random number. The drawing's owner can delete any comment.
    </p>

    <h2>Teams</h2>
    <p>
      Everyone in a team can open all its drawings and comments. The team's
      owner sees the name and email address of everyone in it. What you make in
      a team belongs to the team, and stays there when you leave or delete your
      account. Drawings outside the team stay private.
    </p>

    <h2>AI apps</h2>
    <p>
      If you connect an AI app like Claude, it can read all your drawings and
      folders, and change them. It can use the drawings of a team only if you
      allow that when you connect it. What it reads goes to the company behind
      the app, whose own privacy terms apply. You can disconnect it in the
      settings.
    </p>

    <h2>Deleting it</h2>
    <p>
      Drawings and folders you delete go to the trash, where you can delete them
      for good. What's older than 30 days there is deleted the next time you
      open your dashboard. To remove everything, choose “Delete account” in the
      settings: it deletes your drawings, images, folders, library and account,
      and the teams you own with everything in them. Comments you wrote on
      others' drawings stay there, with your name.
    </p>

    <h2>Other services</h2>
    <p>
      Shareable links from “Export”, AI features and the library browser send
      what you use them for to servers run by the Excalidraw project.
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
