import {createContext, useContext} from "react";

// Shared by the admin pages:
//   api, put        portal API and the PUT-to-storage function (real or mock)
//   handleError(e)  sends 401/403 to the sign-in gate; returns a message to show
//   links           delivery id → link, for this tab only. The secret is never
//                   stored server-side, so a link is known only right after it's
//                   created or reissued.
//   rememberLink(id, link)
export const AdminContext = createContext(null);

export function useAdmin() {
    const value = useContext(AdminContext);
    if (!value) throw new Error("useAdmin must be used inside the admin panel");
    return value;
}
