import { adminRoute } from "@/features/access";
import { getDocuments, uploadDocument } from "@/features/knowledge";

export const GET = adminRoute(getDocuments);
export const POST = adminRoute(uploadDocument);
