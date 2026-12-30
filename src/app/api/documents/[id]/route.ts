import { adminRoute } from "@/features/access";
import { removeDocument } from "@/features/knowledge";

export const DELETE = adminRoute(removeDocument);
