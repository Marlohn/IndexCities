# Protocolo do oráculo de equivalência (experimento TS × motor oficial C#)

Registrado em 2026-12-06. Ferramenta: `tools/compare_census.ts`. Saída bruta das
rodadas em `tmp/ts_census_last.txt` e `tmp/official_census_last.txt`.

## 1. Objetivo

Responder, com números reproduzíveis, à pergunta: **o motor TypeScript do
experimento se comporta como o motor oficial?** Não se procura igualdade de
estado (impossível), e sim equivalência *comportamental*: as mesmas invariantes
valem, as distribuições de estado são da mesma forma, os fluxos por Sim-dia têm a
mesma ordem de grandeza e o custo por Sim-dia é coerente com o nível de detalhe
de cada motor.

## 2. Por que a comparação é comportamental e não bit a bit

- **Modelos diferentes.** O TS é orientado a eventos: cada Sim planeja o dia,
  executa uma cadeia `DAILY → DEPART → ARRIVE → SHIFT_END → SHOP → HOME` e a
  posição em qualquer minuto é derivada analiticamente do itinerário. O oficial
  dá passos fixos de 2 s e simula veículos como entidades, faixas, filas,
  semáforos, travessias e obras.
- **Cenários diferentes.** O censo oficial roda as fixtures do headless
  (`cycle`, uma cidade montada em `CityCycleTests`, com 47–48 Sims; ou `grid`).
  O censo do TS gera uma cidade de 10 mil Sims a partir da semente. **Mesma
  semente não significa mesma cidade**: os geradores e os sorteios são outros.
- **Escalas diferentes.** População 48 × 10.106; moedas e níveis de preço
  próprios de cada modelo (R$ anuais no TS, unidades de *tuning* no oficial).
- **O que pode ser igual:** invariantes (população viva, contabilidade,
  oferta monetária), distribuição de estados no tempo, taxas por Sim-dia e
  resposta causal a estímulos. É isso que o protocolo mede.

## 3. Cenários comparados

| | Experimento TS | Oficial C# |
|---|---|---|
| Comando | `node src/run.ts census --pop 10000 --years 1 --seed 42` | `dotnet run -c Release --no-build -- census cycle --days=7 --seed=42` |
| Cidade | gerada da semente, malha em grade | fixture `cycle` (obras reais), 42 veículos |
| Sims vivos (média) | 10.106 | 47,6 |
| Janela | 30 dias (o censo do TS limita a 30) | 7 dias medidos + 2 de aquecimento |

O censo do TS amostra o estado **uma vez por dia, às 10:00**. O oficial amostra
**a cada 2 s durante o dia inteiro** (302.400 passos, 14.379.757 amostras de
cidadãos). Para comparar a distribuição de estados como grandezas iguais, a
ferramenta percorre os mesmos 30 dias do TS e amostra a cada 10 minutos via
`positionAt` (43.657.632 amostras Sim-minuto, ~2 s), sem alterar `src/`.

## 4. Métricas comparáveis e diferença aceitável

Valores da rodada real (`node tools/compare_census.ts`, 7 dias oficiais).

| Métrica | TS | Oficial | Razão | Aceitável | Por quê |
|---|---:|---:|---:|---|---|
| ms por Sim-dia | 0,0020 | 464,8 | 2,3e5 | ≥ 100× | O oficial paga veículos, filas e semáforos por passo de 2 s; o TS salta de evento em evento. A faixa é larga de propósito: o tempo de parede varia com a carga da máquina (já medimos 1,3e4 num dia isolado e 3,0e5 numa rodada de 7 dias mais lenta). |
| fração do tempo parado (casa+trabalho) | 96,1% | 92,6% | 1,04 | ±5 p.p. | Fixtures, definições e populações diferentes; 5 p.p. ainda pega um erro grosseiro (ex.: cidade que nunca dorme ou nunca sai). |
| fração andando | 0,9% | 1,1% | 0,79 | ±5 p.p. | Idem; a fração é pequena, então o limite útil é em pontos percentuais, não em razão. |
| fração em veículo | 3,0% | 6,3% | 0,48 | ±5 p.p. | O TS não tem veículo como entidade e conta ônibus/carro/bicicleta como "veículo"; o oficial conta só quem está dentro de um veículo. |
| refeições por Sim-dia | 2,90 | 1,86 | 1,56 | 0,5–2× | Contabilizações diferentes (o TS conta refeições do dia; o oficial conta entradas "Consumiu 1 alimento" no histórico). Dentro de um fator 2, ambos alimentam a população a um ritmo plausível. |
| salários por Sim-dia | 50,78 | 13,18 | 3,85 | 0,1–10× | Moedas e economias com escalas próprias: só sinal e ordem de grandeza são comparáveis. O fator 10 para cada lado cobre diferenças de unidade sem aceitar um fluxo desligado. |
| salário por refeição | 17,50 | 7,09 | 2,47 | 0,1–10× | Razão interna de cada modelo: testa se a proporção renda/consumo é da mesma ordem, sem depender da moeda. |
| conservação de dinheiro | deriva −29,36 R$ em 30 dias (tolerância 1.716,77) | `INVARIANTS OK` (oferta monetária exata) | – | obrigatório | O TS usa saldos Float32 (tolerância relativa 1e-5, a mesma de `test/money.test.ts`); o oficial compara o total com `Tuning.TotalMoney` exato em `CheckInvariants`. |
| saúde média (0–100) | 79,7 | 98,1 | −18,4 | ±25 pontos | Fórmulas diferentes (o TS envelhece/adoece em 30 dias; a fixture oficial é adulta e saudável). ±25 = um quarto da escala: pega colapso (perto de 0) sem exigir a mesma fórmula. |
| satisfação média (0–100) | 71,2 | 67,2 | +4,1 | ±25 pontos | Mesma lógica; o oficial cai com o congestionamento dos dias 5–7. |
| invariantes estruturais | hash de estado estável | `INVARIANTS OK` | – | obrigatório | Consistência interna (ids únicos, famílias, estoques, saldos). |

Um `FALHA` pede investigação, não prova bug por si só; `INCONCLUSIVO` não reprova
a execução, mas impede afirmar equivalência plena.

## 5. Métricas NÃO comparáveis

| Métrica | Por que não |
|---|---|
| População absoluta (10.106 × 47,6) | A fixture oficial é uma cidade montada com 48 cidadãos; o TS é uma cidade gerada de 10 mil. Só as *taxas* são comparáveis. |
| Dinheiro absoluto (R$ 171,7 mi) | Unidades, preços e escalas de cada modelo; o total não diz nada sobre o outro. |
| Geometria e fixtures | Malha gerada em grade × cidade de obras reais com lago, prédios, faixas e semáforos. Mesma semente não gera a mesma cidade. |
| Eventos de histórico por Sim-dia | O TS registra um subconjunto selecionado (~42 eventos/dia na cidade de 10 mil); o oficial soma o histórico por cidadão (~569/dia). Granularidades diferentes. |
| Veículos como entidades, filas, retenções, semáforos | O TS não modela entidades de veículo (limitação registrada no REPORT); o censo oficial mede 12,2% dos veículos em viagem e retenções de 65,7% em "Fila na faixa". |
| Divisão casa × trabalho | O censo oficial só imprime "parados (casa/trabalho/loja)"; a divisão só existe no TS. |
| Desemprego, PIB, aluguel, congestionamento, prefeitura | Não saem no censo oficial. |
| Hash de estado / sha256 do save | Formatos de cada motor; servem como impressão digital de reprodutibilidade interna, nunca entre motores. |

## 6. Como executar

```bash
# na raiz do experimento TS
node tools/compare_census.ts
node tools/compare_census.ts --days=7 --seed=42 --pop=10000
node tools/compare_census.ts --official-log=tmp/official_census_last.txt
```

- O oficial é procurado em `%TEMP%\indexcities-push` (ou `INDEXCITIES_CLONE`) e
  exige o SDK .NET 8+ (nesta máquina: 10.0.402, confirmado).
- Se o clone ou o SDK não existirem, a ferramenta imprime o censo TS e uma
  mensagem dizendo o que falta (inclusive o comando de clone), sem quebrar.
- Custo: ~5 s do lado TS (censo + amostragem densa) e ~3–5 min do lado oficial
  para 7 dias nesta máquina (varia com a carga); a rodada oficial é a parte lenta.
- A saída é determinística do lado TS; do oficial só o tempo de parede varia
  (o sha256 do save foi `3D660ECDDB737F28` nas duas rodadas e no
  `OFFICIAL_ENGINE_BASELINE.md`).

## 7. Saída real

Comando: `node tools/compare_census.ts` (padrões: 7 dias oficiais, semente 42,
10.000 Sims no TS).

```
=== Oráculo de equivalência: censo TS × censo oficial (headless C#) ===

TS      : node src/run.ts census --pop 10000 --years 1 --seed 42
Oficial : dotnet run -c Release --no-build -- census cycle --days=7 --seed=42

== Cenário (contexto, números absolutos não comparáveis) ==
TS      : cidade gerada, 10.000 Sims pedidos, 30 dias, 10.106 Sims vivos em média
Oficial : fixture cycle, 7 dias medidos (+2 de aquecimento), 47,6 Sims vivos em média

== Custo ==
métrica                               TS         Oficial  razão oficial/TS
------------------------  --------------  --------------  ----------------
ms por dia simulado                 20,4          22.110             1,1e3
ms por Sim-dia                    0,0020           464,8             2,3e5

== Distribuição de estados (% do tempo dos Sims) ==
categoria                 TS censo (10:00)  TS amostrado (10 min)  Oficial (2 s)    razão TS/oficial
------------------------  ----------------  --------------------  ------------  ------------------
parado (casa+trabalho)              100,0%                 96,1%         92,6%                1,04
  casa                               52,8%                 81,1%             –                   –
  trabalho                           47,2%                 14,9%             –                   –
andando                               0,0%                  0,9%          1,1%                0,79
em veículo                            0,0%                  3,0%          6,3%                0,48
TS amostrado: 2,3 s para 43.657.632 amostras Sim-minuto (sem mudar src/); o censo do TS só tira uma foto por dia, às 10:00.

== Fluxos por Sim-dia ==
métrica                               TS         Oficial  razão TS/oficial
------------------------  --------------  --------------  ----------------
refeições por Sim-dia               2,90            1,86              1,56
salários por Sim-dia               50,78           13,18              3,85
salário por refeição               17,50            7,09              2,47

== Índices de bem-estar (0–100) ==
métrica                               TS         Oficial  diferença TS−oficial
------------------------  --------------  --------------  ------------------
saúde média                         79,7            98,1               -18,4
satisfação média                    71,2            67,2                +4,1

== Invariantes e impressões digitais ==
dinheiro (TS, 30 d)  : 171.676.983,78 → 171.676.954,42 (deriva -29,36 R$)
invariantes oficial : INVARIANTS OK
hash de estado TS  : 2320100083
save oficial sha256 : 3D660ECDDB737F28

== Veredito ==
[OK]    conservação de dinheiro (TS): deriva R$ -29,36 em 30 dias (tolerância R$ 1.716,77 de 171.676.984)
[OK]    invariantes oficiais: INVARIANTS OK (inclui oferta monetária e saldos, CitySimulation.CheckInvariants)
[OK]    estado parados: TS 96,1% × oficial 92,6% → 3,5 p.p. (limite 5 p.p.)
[OK]    estado andando: TS 0,9% × oficial 1,1% → 0,2 p.p. (limite 5 p.p.)
[OK]    estado em veículo: TS 3,0% × oficial 6,3% → 3,3 p.p. (limite 5 p.p.)
[OK]    refeições por Sim-dia: TS 2,90 × oficial 1,86 → razão 1,56 (aceitável 0,5–2)
[OK]    salários por Sim-dia: TS 50,78 × oficial 13,18 → razão 3,85 (aceitável 0,1–10)
[OK]    salário por refeição: TS 17,50 × oficial 7,09 → razão 2,47 (aceitável 0,1–10)
[OK]    saúde média (0–100): TS 79,7 × oficial 98,1 → diferença -18,4 (limite ±25)
[OK]    satisfação média (0–100): TS 71,2 × oficial 67,2 → diferença +4,1 (limite ±25)
[OK]    custo por Sim-dia: oficial/TS = 2,3e5 (esperado ≥ 100: o oficial simula veículos, filas e semáforos)

Todas as checagens comparáveis passaram.
```

## 8. O que ficou inconclusivo e próxima pergunta

Inconclusivo:

- **Não há cenário comum.** O oficial só roda as fixtures do headless; o TS não
  carrega a fixture oficial. A comparação mede *formas de comportamento*, não a
  mesma cidade sob o mesmo estímulo.
- **Resposta causal ainda não é comparável.** O TS aplica intervenções (rua
  fechada, impostos), mas o censo oficial não expõe nenhum estímulo
  equivalente para medir a reação dos dois motores.
- **Horizonte longo não coberto.** O oficial mede 7 dias (demografia, mercado de
  trabalho e dinheiro são praticamente estáticos na fixture); o TS mede 30.
- **Divisão casa × trabalho, desemprego e mercado de trabalho** só existem no
  lado TS; o oficial não as imprime.
- **A saúde é a maior lacuna** (−18,4 pontos, perto do limite): as fórmulas não
  são as mesmas e a fixture oficial é adulta/saudável. O valor atual é
  compatível, mas não prova equivalência do subsistema de saúde.

Próxima pergunta técnica: **qual é o menor cenário comum que os dois motores
conseguem rodar com o mesmo estímulo**? O caminho mais curto é usar a fixture
`grid` do oficial (`census grid --rows=N --length=M --seed=S`) contra uma cidade
TS com malha e população equivalentes, e escolher um estímulo que os dois lados
já saibam aplicar (ex.: crescimento de moradias, `--growth` no oficial contra a
construção reativa do TS) para comparar a *reação*, não só a distribuição em
repouso.

## 9. Reação ao crescimento (ciclo 2)

Ferramenta: `tools/compare_reaction.ts` (usa `tools/census_lib.ts`, extraído de
`compare_census.ts`). Saídas brutas em `tmp/official_reaction_base.txt` e
`tmp/official_reaction_grown.txt`.

### 9.1 O que `--growth` faz exatamente

Lido de `src/IndexCities.Headless/Fixtures.cs` (Grid/AddHouses) e `Program.cs`:

- Com `--growth=N>0`, a fixture `grid` entra em modo **staged**: cada casa é
  apenas cotada e enfileirada (`_pendingHouses`), em vez de colocada na hora.
- Depois da montagem: `while (AddHouses(sim, N) > 0) { sim.Advance(3600); hours++; }`
  — N casas por hora simulada, **uma hora de simulação entre lotes**, até a fila
  acabar. As casas entram com a obra concluída pelo caminho interno
  `CompleteConstructionProject`.
- Isso acontece **antes** do aquecimento e do censo: o estoque final de casas é o
  mesmo de `--growth=0`; o que muda é que a cidade **viveu** o período de
  enchimento das casas.
- O modo staged também multiplica `FuelTank` por `H/256` (`H=408` → ×1,59).
  **Controle:** `--growth=1000` coloca as 72 casas de uma vez, sem avançar o tempo
  (`GROWTH 1000 casas/h por 0 h ... pop=0`), e reproduziu o comportamento da base
  (veículos em viagem 0,1%, 3,25 s/dia). Logo a reação abaixo vem do enchimento
  gradual em 7 h, não do código staged nem do tanque maior.

### 9.2 Cenário comum escolhido

| | TS | Oficial |
|---|---|---|
| Cidade | `--pop 200` → 250 Sims, 122 domicílios, 127 imóveis, 16 empresas | `grid rows=3 length=400` → 72 casas, 20 locais de trabalho, 110 vagas, 108 moradores |
| Janela | 30 dias | 3 dias medidos + 2 de aquecimento |
| Estímulo | +72 imóveis ao longo dos 7 primeiros dias (`buildHome`, ~11/dia) | `--growth=10` → 10 casas/h por 7 h |
| Dose de controle | +300 imóveis em 30 dias | `--growth=1000` (0 h) |

As duas cidades ficam na mesma ordem de grandeza (dezenas a centenas de moradias
e trabalhadores). O estímulo é **nominalmente o mesmo** ("mais moradias"), mas o
mecanismo de crescimento difere: no oficial, famílias externas ocupam as casas em
horas; no TS, a migração é movida a vagas de emprego e é limitada a
`0,2% da população/mês` (`demography.ts`), então moradia extra não cria
moradores. É por isso que a comparação julga direção e ordem de grandeza, não
igualdade.

### 9.3 Saída real

Comando: `node tools/compare_reaction.ts` (padrões: 3 dias oficiais, `--growth=10`,
TS pop 200 por 30 dias, +72 imóveis em 7 dias).

```
=== Reação ao crescimento: censo TS × censo oficial (headless C#) ===

Oficial : dotnet run -c Release -- census grid --rows=3 --length=400 --days=3 --seed=42
Oficial : dotnet run -c Release -- census grid --rows=3 --length=400 --days=3 --seed=42 --growth=10

== Estímulo ==
TS      : +72 imóveis em 7 dias (buildHome, ~11/dia), mesma semente
Oficial : --growth=10 → 10 casas/h por 7 h simuladas (pop=104 ao fim); fixture grid rows=3 length=400
Cenário : TS pop pedido 200 (250 Sims) × oficial 3 dias (108,0 Sims vivos), grid

== TS: 30 dias, base → estímulo ==
métrica                               base        estímulo               Δ
--------------------------  --------------  --------------  --------------
população viva                         254             254              +0
domicílios                             122             122              +0
imóveis                                127             199             +72
em movimento (% tempo)                2,2%            2,2%      -0,00 p.p.
  em veículo                          1,6%            1,6%      -0,00 p.p.
  andando                             0,6%            0,6%      +0,00 p.p.
ms por dia                             1,2             1,1            0,86
dinheiro (deriva)                    -0,59           -0,63               –

== Oficial: 3 dias medidos, base → estímulo ==
métrica                               base        estímulo               Δ
--------------------------  --------------  --------------  --------------
população viva (média)               108,0           107,7            -0,3
veículos (fim)                          83              83              +0
em movimento (% tempo)                0,9%            8,8%      +7,90 p.p.
  em veículo                          0,0%            7,9%      +7,90 p.p.
  andando                             0,9%            0,9%      +0,00 p.p.
veículos em viagem (% do tempo)            0,1%           13,4%     +13,30 p.p.
veículos retidos (% da viagem)           19,5%           99,8%     +80,30 p.p.
ms por dia                           3.190          23.090            7,24
invariantes                             OK              OK               –

== Leitura cruzada: direção e ordem de grandeza da reação ==
métrica                             TS (base → estímulo)           Oficial (base → estímulo)        reação
--------------------  ----------------------------------  ----------------------------------  ------------
em movimento (%)                2,20 → 2,20 (-0,00 p.p.)            0,90 → 8,80 (+7,90 p.p.)      divergem
em veículo (%)                  1,59 → 1,59 (-0,00 p.p.)            0,00 → 7,90 (+7,90 p.p.)      divergem
população (% da inicial)                1,60 → 1,60 (+0,00%)                0,00 → 0,00 (+0,00%)    sem reação
custo (ms/dia)                          1,2 → 1,1 (0,86)               3.190 → 23.090 (7,24)   informativo

critério: "concordam" = mesma direção e reações dentro de 10× uma da outra; "divergem" = direções opostas, uma reage e a outra não, ou mais de 10×; "sem reação" = ambas abaixo da tolerância; "informativo" = não julgado.

== Invariantes ==
TS      : deriva de dinheiro 0,63 R$ no estímulo (tolerância 1.037,92) → OK
Oficial : INVARIANTS OK no estímulo? sim
```

Sensibilidade (mesma saída oficial salva, dose TS de 300 imóveis em 30 dias):
`em movimento 2,20 → 2,21 (+0,01 p.p.)`, `população 254 → 253`; a conclusão do
lado TS não muda com 2,4× a dose.

### 9.4 O que divergiu

- **Movimento:** o oficial reage (+7,9 p.p. em veículo; 13,4% dos veículos em
  viagem contra 0,1%, e 99,8% do tempo de viagem retido em fila contra 19,5%),
  o TS não (2,20% → 2,20%). Mesma população (108 × 107,7) e mesmos 83 veículos
  no oficial: a diferença é de *estado de trânsito*, não de tamanho.
- **Custo:** ×7,24 no oficial (3.190 → 23.090 ms/dia); no TS fica no ruído
  (×0,86–1,14). É a mesma reação vista pelo relógio.
- **Concordam:** população estável nos dois (o crescimento não muda o número de
  residentes em 3 dias) e invariantes OK nos dois (dinheiro conservado; deriva TS
  de 0,63 R$ contra tolerância de 1.037,92).
- **Causa não provada:** a hipótese é dependência de caminho (as famílias que
  ocupam as primeiras casas colocadas concentram origens e geram fila), mas uma
  semente só não distingue isso de caos de tráfego. O que está medido: a mesma
  cidade final, com a mesma população e os mesmos veículos, opera 7× mais devagar
  se as casas surgiram em 7 h em vez de instantaneamente.

### 9.5 O que ficou inconclusivo e próxima pergunta

- **`--growth` não é um estímulo comum de fato**: o oficial converte moradia em
  moradores em horas; o TS não converte moradia em moradores (migração limitada e
  já no teto). A reação divergente mede os motores, não um erro de um deles.
- **Robustez do lado oficial:** repetir `--growth=10` com 2–3 sementes e com
  `--growth=1` (72 h) para ver se a congestão é sistemática e se cresce com a
  duração do enchimento.
- **Próximo estímulo candidato:** um choque com mecanismo equivalente nos dois —
  tamanho da malha viária (oficial `rows`/`length` × TS `--grid`) ou combustível
  (oficial `stuck --strand` × estoque de combustível do TS) — antes de qualquer
  veredito de equivalência dinâmica.

