# Style Tower Security Specification

## 1. Data Invariants
1. Only verified admins (`najbeenmansuri6@gmail.com` with `email_verified == true` OR a document in `/admins/{uid}`) may create, update, or delete `products`, `categories`, or Storage assets under `products/**`.
2. Public visitors may read `products` and `categories` only; no anonymous writes are allowed anywhere.
3. Every `customers/{customerId}` document belongs strictly to `request.auth.uid == customerId`. Customers cannot self-assign `role` or `isAdmin` fields, cannot read other customers' PII, and cannot `list` the `customers` collection.
4. Every `cart/{userId}` document is strictly private to `request.auth.uid == userId`.
5. Every `orders/{orderId}` document stores `userId == request.auth.uid` on creation with initial status `'Placed'`, server timestamp `request.time`, positive totals, and bounded line items (`<= 30`). Non-admin users can only `get`/`list` their own orders (`resource.data.userId == request.auth.uid`) and cannot alter order status, totals, or ownership.
6. All `/admins/{adminUid}` writes from client SDKs are strictly denied.
7. Terminal order states (`Delivered`, `Cancelled`) cannot be overwritten by non-admin callers.

## 2. Adversarial Payloads ("Dirty Dozen")
1. **Unauthenticated product write**: Anonymous `POST /products/hack` -> `PERMISSION_DENIED`.
2. **Customer product price tamper**: Signed-in non-admin updates `products/alpine-puffer.price` to `1` -> `PERMISSION_DENIED`.
3. **Spoofed unverified admin email**: User with `email == 'najbeenmansuri6@gmail.com'` and `email_verified == false` attempts product write -> `PERMISSION_DENIED`.
4. **Self-assigned admin role on signup**: Customer creates `customers/{uid}` with extra field `isAdmin: true` -> `PERMISSION_DENIED`.
5. **Cross-user PII read**: Customer A calls `get customers/{customerB}` -> `PERMISSION_DENIED`.
6. **Customer directory scraping**: Customer A runs `list customers` -> `PERMISSION_DENIED`.
7. **Cross-user cart hijack**: Customer A writes `cart/{customerB}` -> `PERMISSION_DENIED`.
8. **Order identity spoofing**: Customer A creates `orders/o1` with `userId: customerB` -> `PERMISSION_DENIED`.
9. **Order status shortcutting**: Customer A creates `orders/o2` with `status: 'Delivered'` or updates status to `'Shipped'` -> `PERMISSION_DENIED`.
10. **Ghost shadow field on order**: Customer A creates `orders/o3` with unexpected field `paid: true` -> `PERMISSION_DENIED`.
11. **ID poisoning / oversized string**: Write to `products/{150-char-id}` or `name` of 5,000 chars -> `PERMISSION_DENIED`.
12. **Client admin escalation**: User creates `/admins/{uid}` -> `PERMISSION_DENIED`.
