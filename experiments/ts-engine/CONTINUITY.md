# Continuidade do experimento TypeScript

Registro compacto para retomada sem depender de conversas anteriores.
Atualizado a cada ciclo validado.

## Enquadramento (correções do supervisor, 06/12/2026)

- **Arquitetura do experimento decidida pelo supervisor Claude por delegação do Marlohn em 06/12/2026.**
- **Decisão do Marlohn (07/12): o objetivo agora é PERFORMANCE** - provar que o motor aguenta a vida de 10 mil Sims com o trânsito físico junto. **A economia fica parada.**
- **Trânsito físico integrado (07/12)**: módulo `src/sim/entities.ts`, opcional
  (`--physical`), com carga `--stress` (todo adulto viaja). Estacionamento
  calibrado em **96 vagas por quarteirão** (valor validado no protótipo: com 8,
  só 62% das viagens concluíam) e **grade 14** para a medição, porque a grade 10
  do motor fica em 83–84% de conclusão mesmo com 96 vagas, e a grade 14 cumpre o
  critério de >=95% (98,0%). A grade maior não altera o motor por padrão; é
  escolha de medição a validar.
- **Perfil de CPU (1 dia, grade 14)**: rebuildRoutes 43,5% (quase todo da
  construção inicial do cache de rotas), stepSecond (entidades) 17,7%,
  planDay 3,8%, stepDay 3,3%. O laço físico é o custo dominante do dia.
- **Garagem privada (07/12, decisão local pendente de revisão)**: cada unidade
  residencial tem 1 vaga de garagem, de posse da unidade (não compartilhada); o
  carro do morador volta para ela e só usa a rua quando ela está ocupada; na
  saída, se a faixa da frente está cheia, o carro espera na garagem (sem
  aparecer na via). Desvio limitado a 1 por viagem (fim da tempestade: 1,58 mi
  → 10 mil desvios).
- **Pendência**: caminhões de entrega ainda NÃO são entidades no motor (seguem
  como carga na malha).
- **Causa da acumulação (07/12)**: a vaga de estacionamento na rua nunca era
  liberada quando o carro saía de novo (no protótipo era). As vagas lotavam e a
  rede travava no dia 2. Corrigido: liberação na próxima saída do dono e antes da
  perna de volta, com teste próprio. Depois da correção: 100% de viagens
  concluídas, 0 entidades às 03:00 em 30 dias.
- **Rodada X contaminada**: entidades sintéticas sem dono persistente não liberam
  vaga; os números de X não valem como prova (o protótipo reutiliza o mesmo carro
  nas duas pernas).
- **Estado após a correção (30 dias × s7)**: dia 1 150 ms, dia 5 131, dia 15 117,
  dia 30 272 (1,81×, dia de fechamento mensal), 0 entidades às 03:00, 100%
  concluídas. Medição final de 3×5 anos e 1×80 anos em andamento.
- **Valores escolhidos pelo supervisor são pequenas decisões locais PENDENTES DE REVISÃO HUMANA, não regras:** margem comercial 200%, produtividade 600 refeições/trabalhador, refeição 35 pontos, poupança acima de 3 meses volta ao consumo, filial com caixa acima de 6 meses. **Ficam as correções de bug** (aluguel em dobro, cofre sem dívida, Reserva negativa, custo médio do estoque).
- **"80 anos em 6 h" NÃO é requisito.** A SPEC trata a duração como referência
  de medição. A meta do Marlohn, nas palavras dele: **"meus planos são no mínimo
  10 mil"** (10 mil Sims vivos).
- **Desempenho não pode depender de SIMs parados ou de pouco trânsito** (SPEC).
  Este motor ainda não tem veículos nem pedestres como entidades: os tempos
  medidos **não provam** a meta de desempenho e não devem ser apresentados como
  prova.
- **Decisão do Marlohn (06/12):** este experimento é **mais uma de várias**
  tentativas (as outras são as PRs 52, 55, 57, 58 e 60), **não o caminho
  escolhido**.

## Último estado validado

- Branch: `experiment/ts-simulation-engine` (`experiments/ts-engine`).
- Último commit validado: o commit desta rodada de auditoria (ver histórico da branch).
- Testes: 31/31 (`node --test "test/*.test.ts"`).
- Benchmarks de 80 anos, 3 sementes: ver `REPORT.md` §5 (revalidados a cada
  mudança que altere a dinâmica; o último conjunto completo está lá).
- Orquestração: `orchestration/orchestrate.ts` mantém ciclos retomáveis com trava
  única e detecção de interrupção por heartbeat (demonstrado com interrupção
  controlada e recuperação).

## Evidências reproduzíveis

```bash
node --test "test/*.test.ts"                                  # 39 testes
node src/run.ts run --pop 10000 --years 80 --seed 7           # benchmark
node src/run.ts story --pop 2000 --years 5 --seed 7           # biografia real
node src/run.ts census --pop 10000 --years 1 --seed 42        # censo comparável
node orchestration/orchestrate.ts status                      # estado do ciclo
node tools/compare_census.ts                                 # oráculo TS x C# oficial
```

Arquivos de resultado citados no relatório ficam em `tmp/` (não versionado):
`tests_*.txt`, `res_s*.txt`, `tax_s*.txt`.

## Ciclos registrados

- **Ciclo 1 (oráculo)**: `ORACLE_PROTOCOL.md` + `tools/compare_census.ts` criados por
  subagente desenvolvedor; avaliados pelo orquestrador (testes 39/39, ferramenta
  reproduzida com exit 0). 11 métricas comparáveis passaram; maior lacuna: saúde
  média (−18,4) e ausência de cenário comum entre os motores. Próxima pergunta:
  cenário comum mínimo (fixture `grid` oficial × cidade TS equivalente com o mesmo
  estímulo, ex. crescimento) para comparar a **reação**, não só o repouso.
- **Ciclo 2 (reação)**: crescimento não é estímulo comum. Com +72 imóveis o TS não
  ganhou moradores (migração limitada) e o oficial travou em congestão. Evidência,
  não conclusão sobre o motor oficial (uma semente).
- **Ciclo 3 (migração)**: a válvula passou a ler vagas reais de unidade e emprego.
  A primeira correção estourou o teto (75.746 habitantes no ano 68, detectado numa
  execução que morreu no ano 68 sem processo vivo às 18:14). O teto era 0,2%/mês da
  população, que compõe ~5× em 68 anos. Reapertado para 0,05%/mês com preenchimento
  de 2% do estoque de vagas; 45/45 testes; benchmark de 80 anos reexecutado:
  mínimo diário 10.101, máximo 21.322, final 21.321 em 1.031 s.

## Hipóteses descartadas (e por quê)

- **Migração reagindo ao número bruto de vagas abertas**: causou imigração
  exponencial (18 mil habitantes no ano 18). Mantido o proxy conservador.
- **Construção dimensionada apenas por leitos totais**: não muda nada, porque
  o problema é a distribuição (famílias grandes em unidades pequenas), não o
  total de leitos.
- **Superlotação livre sem suavizar a penalidade de fertilidade**: permitir
  superlotar reduziu despejos, mas a penalidade 0,5 derrubou a população para
  7,6 mil em 80 anos. Suavizada para 0,8 e fertilidade calibrada em 1,55.
- **Escalar a receita das empresas pelo fator de serviço**: é inócuo, pois a
  receita total é a demanda e só a distribuição entre empresas muda. O déficit
  agora atua na produção real.
- **Despejo mensal com dívida perpétua**: ciclo infinito (957 mil despejos em
  20 anos). Corrigido com liquidação e perda absorvida pelo credor, guarda de
  menores e reserva do aluguel na compra de comida.
- **Perdão da dívida de menores debitando o cofre**: destruía dinheiro (a
  auditoria independente mediu −139.953 R$ de deriva em 2 mil Sims/5 anos). O
  credor agora absorve a perda sem movimento de caixa, e o teste de conservação
  roda também por dois anos em 2 mil Sims.
- **Demanda de setor sem oferta**: a parte não distribuída sumia; agora é
  contabilizada como importação paga à Reserva Global.
- **Oferta monetária fixa**: os fluxos externos criavam/destruíam moeda. Agora
  tudo passa pela Reserva Global e o total (agentes + reserva) é constante.

## Correções do ciclo de trânsito (07/12/2026)

- **Relógio dos estudantes**: a cadeia noturna era agendada com minuto-do-dia; agora é tempo absoluto.
- **`sEntity` obsoleto**: o slot reciclado deixava o Sim apontando para entidade de outro; limpo na chegada (achado pela bissecção horária de invariantes, com teste).
- **`start = max(evento, passo)`**: uma entidade não pode começar antes do relógio em que foi criada (era a causa das viagens de "um ano"; p90 caiu de 607 min para 4,7 min).
- **`home()` sem teletransporte**: se a rua da frente está cheia, espera e tenta de novo; no caminho analítico só completa a volta se existir rota (com teste).
- **Pendência (economia congelada)**: a queda de viagens de carro no ano 2 (4.149 → 901 carros/dia) é de DEMANDA, não de trânsito (tentativas caíram junto, 0 viraram ônibus por falta de combustível). Não tratar sem decisão.
- **Decisão de teste do supervisor (07/12/2026, NÃO é regra do jogo)**: a cidade do benchmark usa a **menor grade que cumpra**, na semente 7 por 30 dias no laço real, "ativas às 03:00 < 50" nos dias 10/20/30 e ≥95% das viagens concluídas. Medidas: grade 18 → 14/11/17 ativas, 275 ms/dia, 100% concluídas, mediana 4,4 min, p90 7,9; grade 22 → 17/18/14, 307 ms, 100%, 5,4/9,7; grade 26 → 17/24/24, 328 ms, 100%, 6,2/10,7. **Escolhida a 18.** O `gridForPopulation` do jogo não foi alterado.
- **Correção do menor (07/12)**: menor de 18 anos nunca gera entidade-carro (vai a pé); `hCars` por domicílio limita os carros na rede (1 por adulto 18-64, teto 3). Dois testes novos.
- **Pendência de teste (marcada como todo, sem afrouxar)**: em 1 mil Sims, 0,4% das viagens ainda têm |duração − visitas| > 1 (máx. 210 s); em 10 mil Sims, 0.
- **Acumulação de entidades (07/12, causa medida)**: a semente 7 roda 60 dias sem travar (~30 mil eventos/dia, nenhum laço), mas as entidades ativas crescem de 74 para ~4.100 porque as viagens não concluídas persistem, e o custo por dia sobe de 140 ms para 6,7–12,5 s. A hipótese de "laço infinito de eventos" foi REFUTADA pela medição. Consequência: 80 anos a ~10 s/dia ≈ 9 dias de cálculo. É o bloqueio central de desempenho. Os retries são limitados (6 × 10 min) e os testes existentes já exigem `sEvMin > now` (nenhum reagendamento para o passado).
- **Bissecção por commit (07/12)**: o acúmulo **já existe no commit-base** da integração (`ba11c19`: 2.866 presos, 2.049 ms no dia 30) — não é regressão das mudanças recentes (`c0ed00e`: 3.982/7.583; `91dc953`: 3.881/12.182). A medição anterior de "0 presos" não se reproduz com amostragem consistente: aquele teste dava 3 h de passo extras a cada dia (90 h simuladas a mais em 30 dias).

## Equivalência do pedestre dorminhoco (07/12/2026)

- **Objetivo**: `sleepPeds` (pedestre processado só nos baldes de despertar) tem de
  reproduzir o modo base (`sleepPeds=false`). Motivo: em 5 anos o custo por dia
  cresce de ~490 para ~1.190 ms e o passo por segundo dos pedestres é 74% da CPU.
- **Hipótese confirmada**: pedestres que concluem no mesmo segundo concluem em
  ordem diferente (lista no base, balde FIFO no dorminhoco); `complete()` agenda
  ARRIVE e o heap desempatava eventos do mesmo minuto pela ordem de inserção, o
  que mudava a sequência de sorteios. Primeira diferença de inserção no minuto
  740 (antes do 2122 do relato): mesmos 5 eventos do minuto em ordem trocada.
- **Correção**: desempate determinístico do heap por `(minuto, Sim, código)` e só
  depois a ordem de inserção (`src/core/heap.ts`). Isso muda o comportamento do
  modo base: **nova linha de base**, 30 dias, semente 7, 800 Sims, grade 8,
  físico, stress: pedestres concluídos **14.098**, carros **22.599**,
  população **852**, dinheiro **107.610.082,35**, `behaviorHash`
  **2.114.468.949**, 7 entidades ativas. Linha anterior (antes do desempate):
  14.092 / 22.604 / 855 / 107.610.082,31 / 2.467.413.017. Motivo da mudança: a
  ordem de eventos do mesmo minuto passou a ser propriedade dos eventos, não da
  ordem em que foram empilhados.
- **Ajustes de medição**: `stepClockAbs` atualizado quando o laço pula direto
  para o próximo evento (antes ficava velho e o oráculo gravava um horário de
  spawn falso; nenhum efeito no comportamento); `behaviorHash` passou a ler
  "andando" como estado observável (`pedWalking` ou `slot>0`) em vez do detalhe
  interno de cada modo.
- **Segunda causa, achada na prova de 60 dias (grade 18)**: o heap comparava o
  minuto fracionário no `push` (ex.: 481,507) mas guardava truncado (481), o que
  quebrava a invariante do heap e podia esconder um evento menor atrás de um
  maior. Corrigido normalizando o tempo no `push` (`Math.trunc`). A linha de base
  de 30 dias não mudou com isso (14.098 / 22.599 / 852 / 107.610.082,35 /
  2.114.468.949), mas a de grade 18 mudou.
- **Otimização**: com `sleepPeds`, o `stepSecond` não percorre mais a lista de
  pedestres (só a de carros); os pedestres dormindo são tratados só pelos baldes.
  A ordem relativa dos carros não muda: a passada 0 é apenas `carList` (as listas
  são separadas desde 45c47c9).
- **Prova final**: oráculo de conjuntos com 0 exclusivas em 2, 3, 30 e 60 dias
  (pop 800, grade 8); 365 dias com pedestres, carros, população, dinheiro e
  `behaviorHash` iguais entre os modos (325.530 / 123.319 / 870 /
  107.610.008,21 / 3.627.790.825). O `sleepPeds` é o padrão e os dois testes de
  equivalência são permanentes (sem `todo`).
- **A/B de 60 dias, grade 18, semente 7, 10 mil Sims, físico+stress**: 45c47c9
  **209 ms/dia**; 8d83cf5+correções com `sleepPeds=false` **218 ms/dia**; com
  `sleepPeds=true` **104 ms/dia** (contagens e hash idênticos entre os dois
  últimos). Perfil do dorminhoco (30 dias): `stepSecond` ainda 72,8% do tempo
  antes da otimização; depois dela, nova medição pendente.
- **Estouro de Int32 em 68 anos (07/12)**: os campos de segundos absolutos do
  trânsito em `entities.ts` (`start`, `segStart`, `wakeAt`, `eFirstVisit`,
  `eLastVisit`, `eMaxGapStart`) viraram `Float64Array`. Depois de 2^31 s eles
  ficavam negativos e a viagem passava a durar ~71,5 milhões de minutos. Os
  campos de MINUTOS absolutos em `world.ts` continuam `Int32` de propósito: 80
  anos são 31,5 milhões de minutos e o limite só chega perto dos 4.000 anos.
  Teste de regressão `test/clock-overflow.test.ts`: mundo saltado para o dia
  24.860 roda 3 dias com durações normais e oráculo de conjuntos sem diferença;
  no código antigo ele falha (duração medida de 4.294.967.578 s). Linha de base
  de 30 e 365 dias inalterada (hashes 2.114.468.949 e 3.627.790.825).
- **Medição de 1 ano (grade 18, semente 7, 10 mil Sims, físico+stress), feita
  antes destas correções**: 387 ms/dia; o valor de "526 ativas às 03:00" está
  ERRADO (o script misturava minuto com segundo e amostrava perto da meia-noite;
  unidade corrigida em `tmp/year_g18.ts`, medição de 03:00 pendente). Tarefa a pé
  média: **11,29 quarteirões ≈ 52,7 min andando** (cada quarteirão = 280 s). O run
  de 80 anos em `tmp/g18_s7_80y.txt` não foi tocado.

## Run final de 80 anos com trânsito físico (v4, commit 5204bb3)

- **MEDIDO** (semente 7, grade 18, 10 mil Sims, físico + stress, `tmp/g18_s7_80y_v4.txt`,
  copiado para `evidence/`): total **2.774 s (46 min)**, máximo de **106 ms/dia**
  sem crescer, RSS máximo **493 MB**, população mínima diária **10.100**, mediana
  3,7–4,2 min e p90 6,4–7,4 min em todos os anos, ativas às 03:00 entre 202 e 315.
  Anos resumidos (ms/dia | mediana | p90 | ativas 03:00): ano 1: 92 | 4,2 | 7,4 | 202;
  ano 10: 100 | 4,1 | 6,7 | 302; ano 20: 99 | 3,9 | 6,6 | 270; ano 40: 95 | 3,9 | 6,7 | 225;
  ano 68: 90 | 3,9 | 6,7 | 206; ano 69: 91 | 4,0 | 6,7 | 220; ano 80: 91 | 3,7 | 6,4 | 227.
- **PROJETADO / não provado**: só uma semente e esta configuração foram medidas;
  generalizar para outras sementes ou cidades maiores é projeção. As rodadas
  v1–v3 em `tmp/` estão superadas (a v1 morreu no ano 43; a v3 mostrava o estouro
  de Int32 a partir do ano 69).
- **Corrigido até aqui**: equivalência do pedestre dorminhoco (baldes = laço por
  segundo, oráculo de conjuntos); heap com desempate (minuto, Sim, código) e
  minuto truncado de forma consistente; segundos absolutos em Float64 (o Int32
  estourava após 68 anos).
- **Ressalvas**: uma única semente nos 80 anos; ônibus e caminhões não são
  entidades; compras são calculadas, não simuladas; a carga `--stress` é de
  teste; a tarefa a pé média de ~53 min ainda não foi explicada; resíduo de
  visitas de 0,4%; economia congelada, com valores locais ainda não revisados
  pelo Marlohn.

## Principal bloqueio

Lacuna de fidelidade: o motor é um núcleo headless com sistemas reais
(dinheiro conservado, eventos por Sim, posições, lojas, infraestrutura), mas
ainda NÃO implementa a camada física do IndexCities descrita na SPEC:
veículos como entidades (combustível, estacionamento, quebras), travessias de
pedestres, materiais de construção e a integração Godot. As comparações de
escala provam o núcleo, não o jogo completo.

## Auditoria independente de 06/12/2026 (principais achados)

- **Relógio misturado** entre tempo absoluto e minuto-do-dia no agendamento da
  partida: a cadeia do trabalhador rodava no "passado". Corrigido (agenda em
  tempo absoluto; itinerário também absoluto).
- **Crescer a malha durante a execução** renumerava distritos e apagava ruas
  fechadas, com ganho de deslocamento desprezível. Descartado: a malha é
  dimensionada uma vez na construção.
- **Volta teleportava** quando não havia rota. Corrigido: o Sim fica onde está.
- **Orçamento do migrante** sempre 800 porque o caixa era zerado antes do cálculo.
  Corrigido para usar a poupança trazida.
- **Rateio de 75% do lucro aos trabalhadores** contradiz a SPEC (linha 338:
  o lucro permanece no caixa da empresa). Removido; medição de 20 anos:
  população 13.204, mínimo 10.100, felicidade 32,6 (a renda familiar caiu, a
  calibração de salários é o próximo item).
- **Abertos**: ids de empresas/imóveis/domicílios no histórico ainda são slots;
  saldos privados negativos sem credor registrado; o oráculo tem tolerâncias frouxas.
- **Comércio por loja (ciclo seguinte)**: cada mercearia tem prateleira, recebe
  entregas específicas e recebe a receita da própria venda. A implementação
  revelou três defeitos reais corrigidos: milhares de caminhões carregando
  poucas refeições (carga mínima), pedidos duplicados sem contar o que já estava
  em trânsito (controle por loja) e concentração de clientes numa loja só
  (escolha pela mais próxima com estoque). Em 20 anos: população 11.763,
  mínimo 10.100, cofre positivo, mas **desemprego 31%** porque há só ~20 vagas
  abertas para 2.369 adultos desempregados: as empresas criam menos vagas
  quando perdem lucratividade. Calibração econômica em aberto.
- **Preço da refeição (ciclo atual)**: causa isolada: as lojas vendiam abaixo do
  custo. Tentativa 1 (preço único da cidade, custo = salários + compras + aluguel,
  margem 10%): 5 anos/semente 7 → desemprego **0,6%**, empresas 441. Mas viola a
  regra de preço POR LOJA (SPEC economia:119). Tentativa 2 (preço por loja, mesma
  fórmula): desemprego **40,1%**, empresas 315 — loja com poucas vendas tem custo
  unitário alto, sobe o preço, perde clientes e entra em espiral. Conflito medido
  entre a regra por loja e a estabilidade do setor; aguardando decisão.
- **Decisão local de IA (PENDENTE DE REVISÃO HUMANA)**: margem comercial de
  **200%** sobre (aquisição + frete) e equipe de **1 trabalhador por 600
  refeições/mês** (mínimo 1). Referência do supervisor (06/12/2026): num
  restaurante a comida custa ~30–35% do preço de venda; um atendente serve ~25
  refeições/dia (~600/mês); o salário médio vale ~50–70 refeições, contra ~207
  hoje (1.865 ÷ 9). Continua um parâmetro por loja, literal à SPEC.
- **Custo de estoque (correção autorizada 06/12)**: o preço usa o custo médio
  ponderado da prateleira `(valor + compra × preço pago) ÷ (quantidade + compra)`,
  não mais caixa do mês ÷ vendas do mês (que inflava o custo para R$ 35/refeição).
  Resultado em 5 anos/s7: refeição R$ 9,67 (de R$ 106,51), comida 27% dos
  salários (de 303%), mas **fome 78,1%** e desemprego 60,5% - o problema agora
  é de renda, não da loja. Aguardando decisão.

## Próxima ação técnica concreta

Calibrar salários e preços com a regra de lucro retido (sem dividendos),
mantendo o piso de 10 mil e a conservação, e revalidar o benchmark de 80 anos.
