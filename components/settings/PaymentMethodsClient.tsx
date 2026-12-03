"use client";

import { useState } from "react";

import { SettingsCard } from "@/components/settings/SettingsChrome";
import { PayOnDeliveryClient } from "@/components/settings/PayOnDeliveryClient";
import { UpiQrUploadClient } from "@/components/settings/StoreImagesClient";
import { UpiDetailsClient } from "@/components/settings/UpiDetailsClient";
import { vocabularyForKind, type StoreKind } from "@/lib/store-vocabulary";

/**
 * UPI details + pay on delivery share state: removing the UPI ID warns only
 * when pay on delivery is off, and the pay-on-delivery switch warns when there
 * is no UPI ID. Holding both here keeps the two warnings honest without a reload.
 */
export type PaymentMethodsClientProps = {
  initialUpiId: string | null;
  initialUpiName: string | null;
  /** The seller's own UPI QR picture (`Vendor.upiQrUrl`). */
  initialUpiQrUrl: string | null;
  storeName: string;
  initialAcceptPayOnDelivery: boolean;
  isOwner: boolean;
  storeKind: StoreKind;
  /** Razorpay can take payments, so neither of these is the store's last way to be paid. */
  onlinePayment: boolean;
};

export function PaymentMethodsClient({
  initialUpiId,
  initialUpiName,
  initialUpiQrUrl,
  storeName,
  initialAcceptPayOnDelivery,
  isOwner,
  storeKind,
  onlinePayment,
}: PaymentMethodsClientProps) {
  const [hasUpiId, setHasUpiId] = useState(Boolean(initialUpiId));
  const [payOnDelivery, setPayOnDelivery] = useState(initialAcceptPayOnDelivery);

  return (
    <>
      <SettingsCard
        title="UPI"
        description="Your UPI ID goes on the payment QR on your store page and at the counter."
      >
          <UpiDetailsClient
            initialUpiId={initialUpiId}
            initialUpiName={initialUpiName}
            acceptPayOnDelivery={payOnDelivery}
            onlinePayment={onlinePayment}
            isOwner={isOwner}
            storeKind={storeKind}
            onSaved={(id) => setHasUpiId(Boolean(id))}
          />
          <div className="mt-6 border-t pt-6">
            <UpiQrUploadClient storeName={storeName} initialUrl={initialUpiQrUrl} isOwner={isOwner} />
          </div>
      </SettingsCard>

      <SettingsCard
        title="Pay on delivery"
        description={`For online orders and pre-orders: let customers pay when they get their ${vocabularyForKind(storeKind).goods}.`}
      >
          <PayOnDeliveryClient
            initialAcceptPayOnDelivery={initialAcceptPayOnDelivery}
            hasUpiId={hasUpiId || onlinePayment}
            onChange={setPayOnDelivery}
            storeKind={storeKind}
          />
      </SettingsCard>
    </>
  );
}
