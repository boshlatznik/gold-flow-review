/**
 * ה־AsyncLocalStorage של ההיקף לכל בקשה (lib/db-scope.ts). רק בשרת — נטען מתוך ה־middleware ב־src/start.ts ומהבדיקות.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { setScopeStorage, type DbScope } from "@/lib/db-scope";

setScopeStorage(new AsyncLocalStorage<DbScope>());

export { runScoped, newScope, currentScope } from "@/lib/db-scope";
