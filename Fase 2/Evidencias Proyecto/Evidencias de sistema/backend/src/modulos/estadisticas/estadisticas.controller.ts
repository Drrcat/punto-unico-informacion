import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard, Permisos } from '../../common/auth/admin.guard';
import { PERMISOS } from '../../common/auth/permisos';
import { RangoEstadisticasDto, RegistrarSeleccionDto } from './estadisticas.dto';
import { EstadisticasService } from './estadisticas.service';

@ApiTags('Estadísticas')
@Controller('estadisticas')
export class EstadisticasController {
  constructor(private readonly estadisticas: EstadisticasService) {}

  @Post('selecciones')
  @HttpCode(204)
  @ApiOperation({ summary: 'El tótem informa que se eligió una sala (clic en el mapa o resultado del buscador).' })
  async registrar(@Body() dto: RegistrarSeleccionDto): Promise<void> {
    await this.estadisticas.registrarSeleccion(dto);
  }

  @Get('salas')
  @UseGuards(AdminGuard)
  @Permisos(PERMISOS.ESTADISTICA_VER)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Salas más consultadas en el tótem, con totales por origen y serie por día.' })
  resumen(@Query() q: RangoEstadisticasDto) {
    return this.estadisticas.resumen(q);
  }

  @Get('salas/:id')
  @UseGuards(AdminGuard)
  @Permisos(PERMISOS.ESTADISTICA_VER)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Consultas de una sala por día y los textos con que la buscaron.' })
  sala(@Param('id', ParseIntPipe) id: number, @Query() q: RangoEstadisticasDto) {
    return this.estadisticas.sala(id, q);
  }
}
