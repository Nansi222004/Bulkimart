import PrivacyPolicy from "../models/PrivacyPolicy.js";

export const DEFAULT_PRIVACY_POLICIES = [
  {
    role: "user",
    roleTitle: "Customer & User Privacy Policy",
    slug: "user-policy",
    summary:
      "Your privacy and data security are our highest priorities across all shopping, quick-commerce, and delivery interactions on Bulkimart.",
    version: "1.0.0",
    sections: [
      {
        id: "user-sec-1",
        title: "1. Information We Collect",
        content:
          "We collect essential account details (mobile number, profile name, optional email), saved delivery addresses, order history, and secure payment tokens to process your orders efficiently.",
        points: [
          "Basic Profile: Name, Phone Number, Email Address",
          "Delivery Data: Saved addresses, landmarks, geolocated coordinates",
          "Order & Financial: Order history, cart items, tokenized payment references",
        ],
        order: 1,
      },
      {
        id: "user-sec-2",
        title: "2. Location & Live Order Tracking",
        content:
          "Location data is accessed only when granted permission to accurately pin your delivery address, match nearby dark stores/sellers, and enable live order dispatch tracking.",
        points: [
          "Address Pinpoint Accuracy during checkout",
          "Finding nearest active Dark Stores & Fulfillment Centers",
          "Real-time Rider Tracking during active delivery dispatches",
        ],
        order: 2,
      },
      {
        id: "user-sec-3",
        title: "3. Data Protection & Encryption Security",
        content:
          "All network requests are transmitted over encrypted HTTPS/TLS protocols. Sensitive payment credentials or raw credit/debit card numbers are never stored on our servers.",
        points: [
          "End-to-End SSL Encryption for all API traffic",
          "RBI & PCI-DSS Compliant Payment Gateway integration",
          "Strict Database Access Control & audit logs",
        ],
        order: 3,
      },
      {
        id: "user-sec-4",
        title: "4. Partner Information Sharing",
        content:
          "Order information is shared strictly on a need-to-know basis with fulfillment sellers and assigned delivery partners necessary to complete your delivery. We never sell user data to 3rd party brokers.",
        points: [
          "Seller gets item list & anonymized delivery destination",
          "Delivery rider gets delivery address & contact number during active trip",
          "No third-party advertising tracking or data selling",
        ],
        order: 4,
      },
      {
        id: "user-sec-5",
        title: "5. User Rights & Support Contact",
        content:
          "You have full rights to inspect, update, or request deletion of your account details. For any privacy queries or data requests, reach out via Help & Support or support@nhcone.com.",
        points: [
          "Right to update profile details anytime",
          "Right to delete saved delivery addresses",
          "24/7 Support ticket system for data privacy inquiries",
        ],
        order: 5,
      },
    ],
  },
  {
    role: "seller",
    roleTitle: "Vendor & Seller Privacy Policy",
    slug: "seller-policy",
    summary:
      "Policies governing seller registration details, GST/FSSAI records, product catalogs, order fulfillment logs, and financial payout processing.",
    version: "1.0.0",
    sections: [
      {
        id: "seller-sec-1",
        title: "1. Seller Identity & Verification Data",
        content:
          "We collect seller business profiles, owner contact numbers, shop addresses, GSTIN, FSSAI certificates, and bank account details required for identity verification and legally compliant payout transfers.",
        points: [
          "Business Registration & PAN/GST details",
          "FSSAI license numbers for food & grocery sellers",
          "Verified Bank Account details for automated payouts",
        ],
        order: 1,
      },
      {
        id: "seller-sec-2",
        title: "2. Product Catalog & Pricing Transparency",
        content:
          "Product images, prices, stock levels, and store opening hours published by sellers are displayed on the platform to facilitate customer ordering and dynamic inventory management.",
        points: [
          "Stock levels updated in real-time",
          "Store operating hours & surge capacity status",
          "Product approval audit logs for compliance",
        ],
        order: 2,
      },
      {
        id: "seller-sec-3",
        title: "3. Order Fulfillment & Payout Audit Trails",
        content:
          "All order acceptances, preparation times, platform commission deductions, and daily/weekly payout summaries are recorded to provide full accounting transparency to vendors.",
        points: [
          "Immutable transaction history for seller payouts",
          "Commission & platform fee breakdown for every order",
          "Return & refund adjustment tracking",
        ],
        order: 3,
      },
      {
        id: "seller-sec-4",
        title: "4. Data Confidentiality & Protection",
        content:
          "Seller financial records and customer order details shared with vendors must be handled in strict confidentiality. Misuse of customer personal contact details for off-platform sales is prohibited.",
        points: [
          "Customer phone numbers masked where feasible",
          "Strict prohibition against off-platform contact",
          "Encrypted storage of seller banking details",
        ],
        order: 4,
      },
    ],
  },
  {
    role: "delivery",
    roleTitle: "Delivery Partner & Rider Privacy Policy",
    slug: "delivery-policy",
    summary:
      "Guidelines regarding background location tracking, rider identity verification, trip dispatches, earnings calculation, and rider safety.",
    version: "1.0.0",
    sections: [
      {
        id: "delivery-sec-1",
        title: "1. Continuous Background Location Tracking",
        content:
          "To assign nearby delivery orders, calculate optimal navigation routes, and provide customers with live order dispatch tracking, the delivery partner app accesses location data even when running in the background while duty mode is ON.",
        points: [
          "Location collected ONLY when Duty Status is set to ACTIVE/ON",
          "Used for automated order dispatching & optimal route calculation",
          "Location tracking pauses automatically when duty is OFF",
        ],
        order: 1,
      },
      {
        id: "delivery-sec-2",
        title: "2. Rider Verification & KYC Records",
        content:
          "We collect Driving License details, Vehicle Registration documents, Aadhaar/ID proof, and selfie photos to verify rider identity and maintain platform safety standards.",
        points: [
          "Driving License & Vehicle Registration Verification",
          "Identity proof for background verification",
          "Profile photo for customer delivery identification",
        ],
        order: 2,
      },
      {
        id: "delivery-sec-3",
        title: "3. Rider Earnings, Tips & Payout Logs",
        content:
          "Trip distances, order delivery completions, customer tips, and payout disbursements are tracked accurately to ensure transparent daily/weekly rider payouts.",
        points: [
          "100% Customer Tips passed directly to delivery partner",
          "Transparent distance-based base pay + surge incentives",
          "Direct Bank/UPI Payout transfer logs",
        ],
        order: 3,
      },
      {
        id: "delivery-sec-4",
        title: "4. Rider Safety & Emergency Contacts",
        content:
          "Emergency contact details and SOS alerts raised in the delivery app are processed instantly by our dispatch and support safety desk.",
        points: [
          "SOS emergency button location sharing",
          "24/7 Rider support desk access",
          "Accident insurance claim assistance data",
        ],
        order: 4,
      },
    ],
  },
  // Website policies. They describe how orders, returns and refunds work in the code; an admin can edit them.
  {
    role: "terms",
    roleTitle: "Terms & Conditions",
    slug: "terms",
    summary: "These terms apply when you use the Bulkimart website or apps. By creating an account or placing an order you agree to them.",
    version: "1.0.0",
    sections: [
      {
        id: "terms-sec-1",
        title: "1. About Bulkimart",
        content: "Bulkimart is an online marketplace. Products are listed and sold by independent sellers; Bulkimart provides the platform, payment collection, delivery support and customer support. The company that runs Bulkimart and its address are shown on the Contact page.",
        points: [],
        order: 1
      },
      {
        id: "terms-sec-2",
        title: "2. Your account",
        content: "You sign in with your mobile number and a one-time password (OTP). Keep your phone and OTP private, and give correct contact and address details.",
        points: [
          "Never share your OTP with anyone, including anyone who says they are from Bulkimart.",
          "You are responsible for orders placed from your account. Tell us at once if you think someone else has used it."
        ],
        order: 2
      },
      {
        id: "terms-sec-3",
        title: "3. Prices and orders",
        content: "Prices, delivery charges and any other fees are shown before you pay. An order is a request to buy; the seller can accept it or cancel it, for example when an item is out of stock.",
        points: [
          "If an order you paid for is cancelled, the money is returned as described in the Refund & Cancellation Policy.",
          "If a price or description is clearly wrong because of an error, the order may be cancelled and refunded."
        ],
        order: 3
      },
      {
        id: "terms-sec-4",
        title: "4. Payments",
        content: "Online payments are handled by our payment partner. Cash on Delivery is offered only on orders where it is shown at checkout. Bulkimart does not store your full card details.",
        points: [],
        order: 4
      },
      {
        id: "terms-sec-5",
        title: "5. Parcel and other services",
        content: "Parcel delivery, legal and other services have their own details, prices and conditions, shown before you book. Do not send items that are illegal, dangerous or on the prohibited list shown when booking.",
        points: [],
        order: 5
      },
      {
        id: "terms-sec-6",
        title: "6. Fair use",
        content: "Do not misuse the platform.",
        points: [
          "No false orders, fake reviews, fraud or abuse of offers and refunds.",
          "No attempt to break, copy or overload the website or apps.",
          "Bulkimart may limit or close accounts that break these terms or the law."
        ],
        order: 6
      },
      {
        id: "terms-sec-7",
        title: "7. Responsibility",
        content: "Sellers are responsible for their products and for the accuracy of their listings. Nothing in these terms takes away rights you have under Indian consumer law.",
        points: [],
        order: 7
      },
      {
        id: "terms-sec-8",
        title: "8. Changes and law",
        content: "We may update these terms; the version and date are shown on this page. These terms follow the laws of India.",
        points: [],
        order: 8
      },
      {
        id: "terms-sec-9",
        title: "9. Contact",
        content: "For questions or complaints, use Help & Support in your account or the details on the Contact page.",
        points: [],
        order: 9
      }
    ]
  },
  {
    role: "refund",
    roleTitle: "Refund & Cancellation Policy",
    slug: "refund-policy",
    summary: "How to cancel an order, return or exchange an item, and get your money back on Bulkimart.",
    version: "1.0.0",
    sections: [
      {
        id: "refund-sec-1",
        title: "1. Cancelling an order",
        content: "You can cancel from My Orders while the order is placed, confirmed or being prepared. If a courier is already booked, we cancel the courier booking first and then your order.",
        points: [
          "Once the parcel has been picked up or is on its way, it cannot be cancelled.",
          "A seller may also cancel an order, for example when an item is out of stock."
        ],
        order: 1
      },
      {
        id: "refund-sec-2",
        title: "2. Returning an item",
        content: "Whether an item can be returned, and for how many days after delivery, depends on the product. Check the return information on the product page before you buy. Ask for a return from My Orders within that time.",
        points: [
          "A wrong, damaged or defective item can be returned within the return window shown for the product.",
          "If you chose Easy Returns for a product that offers it, you can return it for any reason within its return window.",
          "Some products cannot be returned. This is shown on the product."
        ],
        order: 2
      },
      {
        id: "refund-sec-3",
        title: "3. Exchanges",
        content: "Where an exchange is offered, you can ask for the same item again, or another option of the same product at the same price, instead of a refund. We collect the first item before the replacement is sent. If the replacement cannot be sent, you get a refund instead.",
        points: [],
        order: 3
      },
      {
        id: "refund-sec-4",
        title: "4. Checking the returned item",
        content: "The seller checks the item after it comes back. Please return it unused, with its tags, box and accessories, unless it arrived damaged or defective. The refund is made after this check.",
        points: [],
        order: 4
      },
      {
        id: "refund-sec-5",
        title: "5. How refunds are paid",
        content: "Refunds go back according to how you paid.",
        points: [
          "Paid online: back to the original payment method.",
          "Paid from your Bulkimart Wallet: back to your wallet.",
          "Cash on Delivery: to your Bulkimart Wallet. If you paid the delivery person by UPI QR, back to that UPI payment."
        ],
        order: 5
      },
      {
        id: "refund-sec-6",
        title: "6. How long refunds take",
        content: "Wallet refunds show in your wallet as soon as they are processed. Refunds to a bank, card or UPI usually take 5 to 7 working days after we process them, depending on your bank.",
        points: [],
        order: 6
      },
      {
        id: "refund-sec-7",
        title: "7. Parcel bookings",
        content: "The cancellation charge for a parcel booking, if any, is shown before you confirm the cancellation.",
        points: [],
        order: 7
      },
      {
        id: "refund-sec-8",
        title: "8. Need help?",
        content: "If a refund is late or a return was refused and you disagree, contact us through Help & Support or the Contact page.",
        points: [],
        order: 8
      }
    ]
  },
  {
    role: "shipping",
    roleTitle: "Shipping & Delivery Policy",
    slug: "shipping-policy",
    summary: "How Bulkimart orders are delivered, what it costs and what to do if something goes wrong.",
    version: "1.0.0",
    sections: [
      {
        id: "shipping-sec-1",
        title: "1. Where we deliver",
        content: "Delivery depends on your address, the seller and the product. Checkout tells you when an item cannot be delivered to your address.",
        points: [],
        order: 1
      },
      {
        id: "shipping-sec-2",
        title: "2. Who delivers",
        content: "Your order may be delivered by a Bulkimart delivery partner, by the store itself, or by a courier company.",
        points: [],
        order: 2
      },
      {
        id: "shipping-sec-3",
        title: "3. Delivery time",
        content: "Quick Commerce orders come from stores near you and are usually delivered the same day. Shop All orders usually take 3 to 7 working days after the seller packs them, and can take longer for remote areas, holidays or bad weather.",
        points: [
          "You can follow your order from My Orders."
        ],
        order: 3
      },
      {
        id: "shipping-sec-4",
        title: "4. Delivery charges",
        content: "Delivery charges and any Cash on Delivery fee are shown at checkout before you pay.",
        points: [],
        order: 4
      },
      {
        id: "shipping-sec-5",
        title: "5. Receiving your order",
        content: "Please make sure someone is available at the address and the phone number is reachable. You may be asked for a delivery OTP; share it only when you have received the parcel.",
        points: [],
        order: 5
      },
      {
        id: "shipping-sec-6",
        title: "6. Late, missing or damaged parcels",
        content: "If your order is late, marked delivered but not received, or arrives damaged, contact us through Help & Support as soon as possible, with photos if the parcel is damaged.",
        points: [],
        order: 6
      },
      {
        id: "shipping-sec-7",
        title: "7. Failed delivery",
        content: "If the parcel cannot be delivered after the attempts made, it may be returned to the seller. Any amount due to you is refunded as described in the Refund & Cancellation Policy.",
        points: [],
        order: 7
      }
    ]
  },
];

export const seedPrivacyPolicies = async () => {
  try {
    for (const policyData of DEFAULT_PRIVACY_POLICIES) {
      const existing = await PrivacyPolicy.findOne({ role: policyData.role });
      if (!existing) {
        await PrivacyPolicy.create(policyData);
        console.log(`[SEED] Created default privacy policy for role: ${policyData.role} (${policyData.slug})`);
      }
    }
  } catch (error) {
    console.warn(`[SEED] Error seeding privacy policies:`, error.message);
  }
};
