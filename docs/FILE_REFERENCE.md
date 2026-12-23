# Code navigation

| Question                                    | Start here                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| What stays mounted between Watch and Music? | [Application shell](../apps/web/src/App.tsx)                                                       |
| How does an invite turn into a socket?      | [Room entry](../apps/web/src/features/rooms/connection.ts)                                         |
| Who owns live changes?                      | [Realtime handlers](../apps/server/src/realtime) and [state services](../apps/server/src/services) |
| Where are shared messages checked?          | [Zod contracts](../packages/contracts/src)                                                         |
| How does a seek reach the decoder?          | [Playback math and integration](architecture/playback-sync.md)                                     |
| How do bytes reach disk?                    | [Protocol implementation map](TRANSFERS.md)                                                        |
| What really runs in tests?                  | [Harness](../e2e/README.md)                                                                        |
