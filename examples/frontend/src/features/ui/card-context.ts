import { createContext } from "react";

/** The id of the card being drawn (null outside a card), so a form inside it can remember that it was answered. */
export const CardIdContext = createContext<string | null>(null);
