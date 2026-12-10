import type { NextRequest } from "next/server";

import { removeStoreImage, uploadStoreImage } from "@/lib/store-image";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The seller's own UPI QR picture (`Vendor.upiQrUrl`) — OWNER only. Contract: lib/store-image.ts. */
export const POST = (req: NextRequest) => uploadStoreImage(req, "upiQr");
export const DELETE = (req: NextRequest) => removeStoreImage(req, "upiQr");
