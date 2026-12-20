import { createSocket } from 'node:dgram'

// Test-only IPv4 STUN Binding response. Advertise the caller's own mapped
// address on this machine without contacting any public ICE service.
export function localStun() {
  const server = createSocket('udp4')
  server.on('message', (packet, remote) => {
    if (
      packet.length < 20 ||
      packet.readUInt16BE(0) !== 1 ||
      packet.readUInt32BE(4) !== 0x2112a442
    )
      return
    const response = Buffer.alloc(32)
    response.writeUInt16BE(0x0101)
    response.writeUInt16BE(12, 2)
    packet.copy(response, 4, 4, 20)
    response.writeUInt16BE(0x0020, 20)
    response.writeUInt16BE(8, 22)
    response[25] = 1
    response.writeUInt16BE(remote.port ^ 0x2112, 26)
    remote.address.split('.').forEach((byte, i) => {
      response[28 + i] = Number(byte) ^ packet[4 + i]
    })
    server.send(response, remote.port, remote.address)
  })
  server.bind(4313, '127.0.0.1')
  return server
}
