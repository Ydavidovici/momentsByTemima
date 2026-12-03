import {createApi} from "./api.js";
import {putBlob} from "./imaging.js";
import {createMockPortal} from "./mockApi.js";

// The real API (same origin, behind nginx), or the in-memory mock for local
// work before portal-service has its routes: `bun run dev:mock`.
export const usingMock = import.meta.env.VITE_PORTAL_MOCK === "1";

const portal = usingMock ? createMockPortal() : {api: createApi(), put: putBlob};

export const api = portal.api;
export const put = portal.put;
