import express from "express";
import cors from "cors";
import { PrismaClient } from "@prisma/client";
import "dotenv/config";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import type { NextFunction, Request, Response } from "express";
import type { JwtPayload } from "jsonwebtoken";
import type { Prisma } from "@prisma/client";
import {
  SHIPPING_TYPES,
  calcShippingCents,
  lineTotalCents,
  volumeDiscountPercent,
} from "./pricing.js";
import type { ShippingType } from "./pricing.js";

const prisma = new PrismaClient();
const app = express();

const rawSecret = process.env.JWT_SECRET;
if (!rawSecret) {
  throw new Error("JWT_SECRET não definido no .env");
}
const JWT_SECRET: string = rawSecret;

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// Hash falso, usado para a comparação demorar o mesmo tempo quando o e-mail não existe
const DUMMY_HASH = bcrypt.hashSync("senha-falsa", 10);

const shippingTypeSchema = z.enum(SHIPPING_TYPES);

const createOrderSchema = z.object({
  paymentMethod: z.enum(["faturado", "pix", "boleto"]),
  shippingMode: z.enum(["unified", "split"]),
  shippingType: shippingTypeSchema.optional(),
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        quantity: z.number().int().min(1).max(10000),
        shippingType: shippingTypeSchema.optional(),
      }),
    )
    .min(1)
    .max(100),
});

class OutOfStockError extends Error {
  sku: string;

  constructor(sku: string) {
    super(`Estoque insuficiente para ${sku}`);
    this.sku = sku;
  }
}

type OrderLine = {
  productId: number;
  sku: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  discountPercent: number;
  lineTotalCents: number;
  shippingType: ShippingType | undefined;
};

type OrderWithItems = Prisma.OrderGetPayload<{ include: { items: true } }>;

function toOrderDto(order: OrderWithItems) {
  return {
    id: order.id,
    code: `PED-${String(order.id).padStart(6, "0")}`,
    createdAt: order.createdAt,
    status: order.status,
    paymentMethod: order.paymentMethod,
    shippingMode: order.shippingMode,
    shippingType: order.shippingType,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    shippingCents: order.shippingCents,
    totalCents: order.totalCents,
    items: order.items.map((item) => ({
      productId: item.productId,
      sku: item.sku,
      name: item.name,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
      discountPercent: item.discountPercent,
      lineTotalCents: item.lineTotalCents,
      shippingType: item.shippingType,
    })),
  };
}

function authenticate(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;

  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ message: "Token não informado." });
    return;
  }

  const token = header.slice("Bearer ".length);

  try {
    const payload = jwt.verify(token, JWT_SECRET, {
      algorithms: ["HS256"],
    }) as JwtPayload;

    res.locals.auth = {
      userId: Number(payload.sub),
      role: payload.role as string,
    };
    next();
  } catch {
    res.status(401).json({ message: "Token inválido ou expirado." });
  }
}

function requireRole(role: string) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (res.locals.auth?.role !== role) {
      res.status(403).json({ message: "Sem permissão para este recurso." });
      return;
    }
    next();
  };
}

app.use(
  cors({
    origin: ["http://localhost:5173", "https://localhost:5173"],
  }),
);
app.use(express.json());

app.get("/products", async (_req, res) => {
  const products = await prisma.product.findMany({ orderBy: { name: "asc" } });
  res.json(products);
});

app.get("/me", authenticate, async (_req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: res.locals.auth.userId },
  });

  if (!user) {
    res.status(401).json({ message: "Usuário não encontrado." });
    return;
  }

  res.json({
    cnpj: user.cnpj,
    companyName: user.companyName,
    email: user.email,
    segment: user.segment,
    role: user.role,
  });
});

// Rotas
app.get("/admin/ping", authenticate, requireRole("ADMIN"), (_req, res) => {
  res.json({ message: "Acesso de administrador confirmado." });
});

app.listen(3333, () => console.log("API rodando em https://localhost:3333"));

app.post("/auth/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Informe e-mail e senha válidos." });
    return;
  }

  const { email, password } = parsed.data;

  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase() },
  });

  const passwordOk = await bcrypt.compare(
    password,
    user?.passwordHash ?? DUMMY_HASH,
  );

  if (!user || !passwordOk) {
    res.status(401).json({ message: "E-mail ou senha inválidos." });
    return;
  }

  const token = jwt.sign({ role: user.role }, JWT_SECRET, {
    subject: String(user.id),
    expiresIn: "2h",
  });

  res.json({
    token,
    user: {
      cnpj: user.cnpj,
      companyName: user.companyName,
      email: user.email,
      segment: user.segment,
      role: user.role,
    },
  });
});

app.post("/orders", authenticate, async (req, res) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Dados do pedido inválidos." });
    return;
  }

  const { paymentMethod, shippingMode, shippingType, items } = parsed.data;

  if (shippingMode === "unified" && !shippingType) {
    res.status(400).json({ message: "Informe o tipo de frete." });
    return;
  }
  if (shippingMode === "split" && items.some((item) => !item.shippingType)) {
    res.status(400).json({ message: "Informe o frete de cada item." });
    return;
  }

  const ids = items.map((item) => item.productId);
  if (new Set(ids).size !== ids.length) {
    res.status(400).json({ message: "Produto repetido no pedido." });
    return;
  }

  const products = await prisma.product.findMany({
    where: { id: { in: ids } },
  });
  const byId = new Map(products.map((product) => [product.id, product]));

  const lines: OrderLine[] = [];
  for (const item of items) {
    const product = byId.get(item.productId);
    if (!product) {
      res
        .status(400)
        .json({ message: `Produto ${item.productId} não existe.` });
      return;
    }
    lines.push({
      productId: product.id,
      sku: product.sku,
      name: product.name,
      quantity: item.quantity,
      unitPriceCents: product.priceCents,
      discountPercent: volumeDiscountPercent(item.quantity),
      lineTotalCents: lineTotalCents(product.priceCents, item.quantity),
      shippingType: item.shippingType,
    });
  }

  const subtotalCents = lines.reduce(
    (sum, l) => sum + l.unitPriceCents * l.quantity,
    0,
  );
  const itemsTotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
  const shippingCents = calcShippingCents(shippingMode, shippingType, lines);
  const discountCents = subtotalCents - itemsTotalCents;
  const totalCents = itemsTotalCents + shippingCents;

  try {
    const order = await prisma.$transaction(async (tx) => {
      for (const line of lines) {
        const updated = await tx.product.updateMany({
          where: { id: line.productId, stock: { gte: line.quantity } },
          data: { stock: { decrement: line.quantity } },
        });
        if (updated.count === 0) throw new OutOfStockError(line.sku);
      }

      return tx.order.create({
        data: {
          userId: res.locals.auth.userId,
          paymentMethod,
          shippingMode,
          shippingType:
            shippingMode === "unified" ? (shippingType ?? null) : null,
          subtotalCents,
          discountCents,
          shippingCents,
          totalCents,
          items: {
            create: lines.map((l) => ({
              productId: l.productId,
              sku: l.sku,
              name: l.name,
              quantity: l.quantity,
              unitPriceCents: l.unitPriceCents,
              discountPercent: l.discountPercent,
              lineTotalCents: l.lineTotalCents,
              shippingType:
                shippingMode === "split" ? (l.shippingType ?? null) : null,
            })),
          },
        },
        include: { items: true },
      });
    });

    res.status(201).json(toOrderDto(order));
  } catch (error) {
    if (error instanceof OutOfStockError) {
      res.status(409).json({ message: error.message });
      return;
    }
    throw error;
  }
});

app.get("/orders", authenticate, async (_req, res) => {
  const orders = await prisma.order.findMany({
    where: { userId: res.locals.auth.userId },
    include: { items: true },
    orderBy: { createdAt: "desc" },
  });

  res.json(orders.map(toOrderDto));
});
