// Sidebar menu (opened from the ☰ button in the header). Every route here is a built screen.
export const MENU_SECTIONS = [
  {
    title: 'Selling',
    items: [
      { title: 'Stock', route: 'Stock', icon: 'layers', hint: 'Stock levels and adjustments' },
      // Shown only once FBB is open, or the seller already has FBB stock or charges (SideMenu checks).
      { title: 'FBB warehouse', route: 'Fbb', icon: 'layers', hint: 'Warehouse stock, receipts and charges', requiresFbb: true },
      { title: 'My brands', route: 'Brands', icon: 'shield', hint: 'Register your trademark brand' },
      { title: 'Bulk upload', route: 'BulkUpload', icon: 'file', hint: 'List many products from an Excel sheet' },
      { title: 'Track orders', route: 'TrackOrders', icon: 'truck', hint: 'Partners, couriers and status trails' },
      { title: 'Returns', route: 'Returns', icon: 'returns', hint: 'Review returns and arrange pickups' },
      { title: 'Product questions', route: 'ProductFaqs', icon: 'help', hint: 'Answer customer questions' },
      { title: 'Campaign offers', route: 'CampaignOffers', icon: 'percent', hint: 'Accept or decline sale campaigns' },
      { title: 'Advertising', route: 'Advertising', icon: 'megaphone', hint: 'Sponsored-category campaigns' },
    ],
  },
  {
    title: 'Money & reports',
    items: [
      { title: 'Sales report', route: 'SalesReport', icon: 'chart', hint: 'Sales figures by storefront' },
      { title: 'Invoices', route: 'Invoices', icon: 'file', hint: 'Tax invoices for delivered orders' },
      { title: 'Payout history', route: 'PayoutHistory', icon: 'rupee', hint: 'Requests and bank transfers' },
      { title: 'Tax statement', route: 'TaxStatement', icon: 'percent', hint: 'TCS and TDS withheld' },
      { title: 'Download reports', route: 'ReportDownloads', icon: 'file', hint: 'GST, tax invoices, payments, reviews' },
    ],
  },
  {
    title: 'Store',
    items: [
      { title: 'Business settings', route: 'BusinessSettings', icon: 'settings', hint: 'Channels, Quick radius, Wholesale, branding' },
      { title: 'Store location', route: 'StoreLocation', icon: 'mapPin', hint: 'Pin your store with GPS' },
      { title: 'Pickup registration', route: 'PickupSync', icon: 'truck', hint: 'Shiprocket pickup location' },
      { title: 'KYC & payout details', route: 'KycDetails', icon: 'shield', hint: 'Bank, GST, PAN and documents' },
      { title: 'My cancellations', route: 'CancellationHistory', icon: 'close', hint: 'Accepted orders you cancelled, warnings and penalties' },
      { title: 'Store cash', route: 'StoreCash', icon: 'rupee', hint: 'COD you collected yourself and Bulkimart\'s share' },
      { title: 'Notifications', route: 'Notifications', icon: 'bell', hint: 'Order, return and payout updates' },
      { title: 'Refer & Earn', route: 'Refer', icon: 'rupee', hint: 'Invite sellers with your code and earn' },
      { title: 'Training videos', route: 'Training', icon: 'play', hint: 'Learn how to use the seller app' },
      { title: 'Support', route: 'Support', icon: 'headset', hint: 'Help line and support tickets' },
      { title: 'Privacy policy', route: 'PrivacyPolicy', icon: 'file', hint: 'How Bulkimart uses seller data' },
    ],
  },
];

export const WEB_ONLY_NOTE = 'E-books, new Wholesale-only listings, advertising payments, GST assistance and services are on the Bulkimart seller website for now.';
