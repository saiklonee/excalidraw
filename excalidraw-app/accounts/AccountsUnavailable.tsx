/** Shown when the accounts pages couldn't be downloaded. */
const AccountsUnavailable = () => (
  <main
    style={{
      height: "100%",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: "1rem",
      fontFamily: "Assistant, system-ui, sans-serif",
      textAlign: "center",
      padding: "1rem",
    }}
  >
    <h1>Couldn't load this page</h1>
    <p>Check your internet connection and try again.</p>
    <button type="button" onClick={() => window.location.reload()}>
      Try again
    </button>
  </main>
);

export default AccountsUnavailable;
