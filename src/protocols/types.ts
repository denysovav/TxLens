import type { Protocol, ProviderIssue } from '../report/schema.ts';

export interface ProtocolLookup extends Protocol {
  errors: ProviderIssue[];
}

export interface ProtocolAdapter {
  name: Protocol['name'];
  findByHash(hash: string): Promise<ProtocolLookup>;
  findByOrderId(orderId: string): Promise<ProtocolLookup>;
  findByRequestId(requestId: string): Promise<ProtocolLookup>;
}
