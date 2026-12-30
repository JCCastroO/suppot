import { adminRoute } from "@/features/access";
import { getDocuments } from "@/features/knowledge";

export const GET = adminRoute(getDocuments);
