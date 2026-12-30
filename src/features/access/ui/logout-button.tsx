import { logOut } from "../server/actions";

export function LogoutButton() {
  return (
    <form action={logOut}>
      <button type="submit" className="rounded border border-zinc-500 px-3 py-2">
        Log out
      </button>
    </form>
  );
}
