# Pesquisa comparativa — desempenho de city builders e trânsito microscópico (30/11/2026)

> Exploração, não fonte de verdade. Não aprova arquitetura, comportamento, dependências, reutilização de código nem implementação. Complementa [benchmark do gênero](genre-benchmark.md), [motor de simulação](simulation-engine-performance-research.md) e [pesquisa transversal](simulation-engine-cross-domain-research.md). A SPEC e ARCHITECTURE prevalecem.

## 1. Resumo executivo

CityRT motivou a investigação, mas não publica uma descrição suficiente de seu motor. Simhood e Civitas fornecem evidência quantitativa muito mais útil; A/B Street e estudos de eventos discretos oferecem referências para o problema físico. Nenhum comprova a combinação integral de regras, população e horizonte do IndexCities. A direção de estudo é eliminar trabalho causalmente redundante em várias fases, manter dados compactos e validar paralelismo apenas onde a ordem dos efeitos é preservada. Não é uma descoberta de arquitetura inédita: as pesquisas anteriores já contêm essas hipóteses. O novo valor é a evidência externa e seus contraexemplos.

## 2. Método e limites

Consulta de páginas oficiais, diários técnicos, documentação de testes e literatura científica em 30/11/2026; confronto com AGENTS, SPEC, ARCHITECTURE, hub e pesquisas temáticas, e registro consolidado da PR58 no HEAD 218ae316435f23167abe96fe37394350494791d9. Dados externos são publicados pelos respectivos autores, não reproduzidos nesta rodada. Não houve execução de jogos, inspeção de código proprietário, benchmark independente ou alteração de motor. FPS, tempo de tick, tempo de dia, número de habitantes, veículos ativos e viagens acumuladas são medidas distintas. Resultados de hardware, regras e cargas diferentes não formam ranking de eficiência.

## 3. CityRT — o que sabemos e o que falta

- Site oficial [C01]: jogo no navegador, trânsito e transporte público. Atualização de 17/11 informa limitação adaptativa a 30 FPS quando a câmera está parada. Isso é evidência de economia de renderização, não de avanço do relógio.
- Regras [C02]: armazenamento no navegador e cópia em nuvem; restrições de engenharia reversa e automação. Não inferir linguagem, algoritmos, threads ou agente persistente apenas por executar no navegador.
- Em aberto: habitantes vivos individualizados, percentual de viagens físicas, frequência de ticks, custo por dia, memória, histórico, congestionamento fora da câmera e manutenção da simulação com tempo acelerado.
- Perguntas úteis ao autor: quantos cidadãos e veículos ativos existem num save grande? Qual tempo de CPU por dia sem renderização? A população tem IDs, família, dinheiro e destino persistentes? Como filas, abastecimento e mudanças de rede invalidam cálculos? Existe benchmark público autorizado? Não houve contato nesta rodada.

## 4. Simhood — economia e pessoas em escala

[C03] informa, em 28/10, 100 mil residentes em cerca de 20 s/dia, quase todo trabalho em um núcleo, 4,6 GB para 101.500 residentes e pausa de planejamento de aproximadamente 11 s. Hardware Apple M4 Max de 16 núcleos. A agenda salta segundos sem trabalho; eventos, sistemas e reações têm ordem definida. O autor relata fingerprints iguais nas otimizações de roteamento. Isso não certifica todas as mudanças futuras.

[C04] registra em 04/11 um milhão de residentes, ~120 s/dia em máquina de 16 núcleos ociosa, pico de 52 GB, e depois ~70 s/dia. Roteamento representava cerca de 60% do custo inicial. Protótipos separados apontam 1,5–4 s/dia e ~2 GB, mas omitem partes do jogo. O alvo de um milhão não é resultado integral comprovado. O uso de dados densos, necessidades calculadas a partir de níveis e instantes, e trabalho distribuído no tempo é promissor; separar mudanças semânticas das otimizações exatas.

**Incompatibilidade decisiva:** viagens usam tempos baseados no tráfego do dia anterior [C03]. A SPEC do IndexCities não permite tratar um congestionamento novo como se não afetasse a viagem pertinente. Agregação de cidades ausentes e amostragem acima de um milhão são propostas externas, não opções automaticamente válidas aqui. Planejamento escalonado pode mudar ordem de compras, estoque e concorrência. Mesmo código em Rust não garante ganho macro.

## 5. Civitas — benchmark de carga aberto

Fonte [C05], documento docs/load-tests.md, blob 7004c935f4c4d646398ac208019f61502fbcd2ae. Node 20.2, Apple M2 Max 12 núcleos/64 GB. Cidade inicial preparada com distritos e prédios pré-construídos, simulação real até estabilizar, depois 2.400 ticks por dia, incluindo flush de rede para três clientes simulados (sem syscalls de socket). Orçamento de tempo real: média até 50 ms e máximo 200 ms/tick a 5 Hz.

| Residentes aproximados | Média antes → depois (ms/tick) | Máximo antes → depois (ms) | Ganho médio calculado |
| --- | ---: | ---: | ---: |
| 3.792 | 6,64 → 1,41 | 133,3 → 23,3 | 4,71x |
| 8.536 | 28,08 → 3,59 | 636,3 → 51,9 | 7,82x |
| 15.168 | 58,99 → 6,40 | 1.246,9 → 38,6 | 9,22x |
| 34.128 | 132,66 → 12,65 | 3.008,7 → 60,8 | 10,49x |

O principal gargalo era busca de candidatos de despacho (findBest: 79,2% do tempo próprio amostrado, depois 0,1%). Mudanças: índice espacial de prédios, seleção antes do roteamento, saída antecipada, divisão do despacho por ticks e fila limitada de viagens. O último cenário corresponde a ~30,36 s/dia de processamento medido, não 0,74 s/dia. O uso de Manhattan em vez da distância de rede e a redistribuição temporal podem alterar resultados; tráfego também mudou entre ensaios. Não é prova diferencial exata.

Após introduzir dados de vida individual (idade, família, saúde, amizades), atualização diária escalonada por ID acrescentou 3–12% de custo médio nos pares de ~15 mil cidadãos. Outro teste com cidade de 60–66 mil reduziu a média de 50,2 para 29,3 ms/tick (sem rede); em Londres houve divergência posterior devido a efeitos colaterais de leitura de congestionamento. A lição é testar leituras aparentemente puras e registrar divergências, não copiar índices já refutados no IndexCities.

## 6. Trânsito individual por eventos e outras referências

| Referência | Evidência | Limite |
| --- | --- | --- |
| A/B Street [C06] | Estados de travessia/espera/fila, posição derivada de tempo e restrições, despertar quando o corpo anterior libera a faixa. | Modelo próprio, não equivalente ao nosso; retries a cada 0,1 s em congestionamento e liberação da traseira são problemas reconhecidos. |
| Kieu et al., SIGSIM-PADS 2025 [C07, C08] | Pacote de reprodução de 28 experimentos, comparação com IDM/SUMO, trajetórias e tempos. | Aproximação de modelo não é igualdade de estado. Não executei o pacote nem confirmei fator de ganho. |
| Artigo de 2024 [C09] | Formalismo de eventos discretos para modelo microscópico urbano, adaptação de Gipps. | Não prova equivalência ao movimento, carga, combustível ou guincho da SPEC. |
| CityFlow [C10] | Simulação microscópica multithread; autores relatam até ~25x frente ao SUMO em redes grandes. | Comparação de modelos diferentes; só trânsito. |
| Benchmark comparativo SUMO/CityFlow/MATSim [C11] | Limites distintos de CPU, memória e JVM em cargas sintéticas. | Não extrapolar número acumulado de veículos para população simultânea ou cidade integrada. |
| Cities: Skylines II [C12, C13] | Uso multicore em rotas e simulação; desenvolvedor identifica frequência de solicitações de rotas como problema. | Não há benchmark de 80 anos nem paridade com nossa economia. |
| Citybound [C14] | Projeto aberto de cidade microscópica, modelo de atores. | Projeto em desenvolvimento, sem escala integral verificada nesta pesquisa. |

A/B Street sugere uma unidade de trabalho que é a mudança de posse física (entrada, saída, liberação da traseira) e não a mera atualização de posição. Em nossa arquitetura isso exigiria preservar a admissão única, os corpos físicos, as reservas, o desempate e a ocorrência de guincho ou bloqueio. Um veículo não pode liberar uma faixa por previsão se a traseira ainda a ocupa. A referência também adverte que trocar polling global por polling local igualmente frequente pode eliminar o ganho em congestionamentos.

## 7. Confronto com o histórico do IndexCities

Fonte [C15], registro consolidado da PR58; números são os registrados, não novas execuções.

- PR51: índices locais 12,52x e 4,8x, sem ganho diário integrado relevante. No cenário de crescimento, MoveVehicles concentrou ~80% de CPU amostrada. Não repetir índices isolados.
- PR53: provas de consumo/estoque em laboratório; não acelerou o motor real de 108 Sims/83 veículos.
- PR55: motor experimental parcial, 10 mil/366 dias em 43,30 s, mas horizonte de 80 anos falhou em sustentabilidade. Não equivale à SPEC e não autoriza portar o motor.
- PR57: 47 Sims ~2,5 s/dia; 108 ~5,25 s/dia. Mesmo eliminar hipoteticamente as três maiores fases deixaria 42–67 vezes o orçamento por quantum nos cenários reais estudados (#280). Não basta atacar só trânsito.
- PR58 H01: 121 Sims vivos no início/fim do dia; 5,596304 → 5,491086 s/dia; quatro checkpoints integrais iguais; 434 testes; 43.200 → 1 chamadas de empréstimo. Ganho de 1,88%, não solução estrutural. Alocação total medida ~2,71 GB/dia (não memória residente). CI [C16].

A meta exploratória de 80 anos em seis horas representa cerca de 0,739 s/dia (365,25 dias/ano), ou 17,1 microssegundos por quantum se todos os 43.200 passos de 2 s forem executados. Já no cenário de 121 Sims há uma diferença de ~7,4x para esse orçamento, antes de chegar a 10 mil. Não extrapolar linearmente para 10 mil. A dificuldade real é o volume de trabalho repetido em várias fases, não a linguagem isolada.

## 8. Hipóteses para avaliação, não plano aprovado

| Hipótese | Prova útil | Motivo para abandonar |
| --- | --- | --- |
| Despertar por dependências reais em múltiplas fases | Contar visitas evitadas, despertares inválidos, custo de manter agenda e ganho integrado em cidade orgânica. | Se a maioria acorda em cada quantum ou o ganho macro é baixo. |
| Intervalos exatos para movimento e operações | Prever primeiro limite físico/temporal; cancelar por mudança da posse, combustível, motorista ou serviço; manter ordem original. Comparar posições e eventos intermediários. | Se certificação/invalidação custa tanto quanto a execução, especialmente em fila. |
| Dados compactos e processamento em lote | Perfil de bytes alocados, GC, largura de banda, acessos e CPU; manter IDs e valores canônicos. | Se cópia e sincronização anulam o ganho ou a representação altera resultados. |
| Paralelismo determinístico | Separar cálculo de leitura de efeitos; confirmar na ordem canônica, testar disputa pelo último estoque e faixa, comparar 1/2/4/8 threads. | Se conflitos são frequentes ou custo de commit serial domina. |
| Histórico compacto e reproduzível | Medir fatos, tamanho de save e disco, recuperação e consulta individual; manter toda informação necessária à regra e ao diagnóstico. | Se replay não é determinístico ou acontecimentos necessários se perdem. |

Não propor troca automática de C# por Rust/C++, GPU, ECS externo, múltiplos processos, agregação por visibilidade, alteração de horários ou relaxamento causal. Primeiro evidenciar o teto de ganho e o custo real. Uma redução local de 90% não ajuda muito se a fase representa 2% do total.

## 9. Critérios para interpretar futuras evidências

Usar motor real como referência, mesmas entradas e seeds, ABBA em processos separados; distinguir fixture pré-construída de crescimento orgânico. Escalas 100/500/2.000/10.000 vivos, estado inicial/final e série de população; incluir congestionamento, entregas, quebra, guincho, falta de combustível, falta de estoque, disputa de recursos, demolição, mudanças de infraestrutura, save/load e ações do jogador. Registrar CPU, wall time/dia, p95/máximo de latência, memória residente, alocação/GC, histórico, viagens, economia e integridade. Medir Godot separadamente.

Comparar estados e fatos nos limites causais, não apenas saldo final; verificar conservação, ordem de desempate e RNG. A prova deve registrar o primeiro desvio. Só medir horizontes maiores após ganho integrado e validade demonstrados; a sustentabilidade demográfica não pode ser artificial. Nenhum teste isolado equivale à entrega.

## 10. Fontes consultadas

- [C01] CityRT, página oficial e changelog: https://cityrt.com/en/
- [C02] CityRT, regras: https://cityrt.com/en/rules
- [C03] Simhood, arquitetura e medições: https://simhood.aurbano.eu/how-it-works/
- [C04] Simhood, Room for a million: https://simhood.aurbano.eu/devlog/2026-11-05-room-for-a-million/
- [C05] Civitas, testes de carga, versão consultada: https://github.com/reneodlt/civitas/blob/main/docs/load-tests.md
- [C06] A/B Street, discrete event simulation: https://a-b-street.github.io/docs/tech/trafficsim/discrete_event/index.html
- [C07] Kieu, Hamri, Haghighi, A New Discrete Event Simulation of Large-Scale Car Traffic at Microscopic Level (2025): https://doi.org/10.1145/3726301.3728409
- [C08] Pacote de reprodução: https://github.com/kieuphuong232/reproducibility-PADS-2025 — https://doi.org/10.5281/zenodo.15283137
- [C09] A discrete event approach to micro-scale traffic modeling in urban environment (2024): https://www.sciencedirect.com/science/article/pii/S1569190X24000340
- [C10] CityFlow: https://cityflow.readthedocs.io/en/latest/introduction.html — https://cityflow-project.github.io/
- [C11] Simulation under stress: a comparative benchmarking of large-scale traffic simulators: https://upcommons.upc.edu/entities/publication/7c36499d-7a45-45b1-a8c6-d707c2a20d89/full
- [C12] Colossal Order, Traffic AI: https://colossalorder.fi/news/development-diary-2-traffic-ai/
- [C13] Cities: Skylines II, A Peek into Performance: https://store.steampowered.com/news/app/949230/view/532128384944178047
- [C14] Citybound: https://github.com/citybound/citybound
- [C15] PR58, registro consolidado: https://github.com/Marlohn/IndexCities/blob/218ae316435f23167abe96fe37394350494791d9/docs/exploration/hybrid-causal-continuity.md
- [C16] CI organic100: https://github.com/Marlohn/IndexCities/actions/runs/45908515549

## Conclusão

A evidência nova reforça eventos discretos, organização de dados e eliminação estrutural de trabalho, mas também expõe simplificações incompatíveis e limites de congestionamento. Não há justificativa para reiniciar as mesmas experiências locais ou copiar outro motor. O diferencial necessário é integrar a aceleração com o comportamento verdadeiro do jogo, medir o ganho macro e refutar rapidamente soluções sem teto suficiente. CityRT permanece referência de produto, não prova de escalabilidade do motor.